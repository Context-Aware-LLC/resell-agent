#!/usr/bin/env node
// The sale watcher, run on the PC that runs Resell Agent: `npm run watch-sales`. It reads Sam's mailbox over IMAP with
// his own app password, and the app never gets mailbox access. Every minute it looks for sale emails and new eBay
// orders, ends the eBay listing of anything that sold elsewhere, and emails Sam where else the item is still up.
// Setup: docs/sale-watch.md. `--dry-run` changes nothing and prints what it would do; `--once` looks once and stops;
// `--dry-run --once --since-days 3` shows what it makes of the last three days of sales.
import "./load-env.js";
import { join } from "node:path";
import { ImapFlow, type MessageStructureObject } from "imapflow";
import nodemailer from "nodemailer";
import { LOCAL_PORT, readAgentKey } from "./agent-link.js";
import { appDataRoot } from "./browser-automation.js";
import { MAIL_MARKETS, type MailMessage } from "./sale-mail.js";
import { AppClosed, checkOnce, readWatchState, writeWatchState, type AppClient, type Mailbox, type MailCursor } from "./sale-watch.js";

const argv = process.argv.slice(2);
const dryRun = argv.includes("--dry-run");
const once = argv.includes("--once");
/** With --dry-run: also read the last N days of mail and eBay orders, to see what the watcher makes of real sales. */
const sinceIndex = argv.indexOf("--since-days");
const sinceDays = sinceIndex === -1 ? 0 : Math.min(30, Math.max(1, Number(argv[sinceIndex + 1]) || 1));
if (sinceDays && !dryRun) {
  console.error("--since-days only goes with --dry-run, so old sales are never acted on.");
  process.exit(2);
}
const env = (name: string) => process.env[name]?.trim() || "";
const log = (line: string) => console.log(`${new Date().toLocaleString()}  ${line}`);

const user = env("SALE_MAIL_USER");
const password = env("SALE_MAIL_APP_PASSWORD").replace(/\s+/g, "");
if (!user || !password) {
  console.error("Set SALE_MAIL_USER and SALE_MAIL_APP_PASSWORD in .env first (docs/sale-watch.md).");
  process.exit(2);
}
const folder = env("SALE_MAIL_FOLDER") || "INBOX";
const seconds = Math.max(30, Number(env("SALE_WATCH_INTERVAL_SECONDS")) || 60);
const statePath = env("SALE_WATCH_STATE_FILE") || join(appDataRoot(), "sale-watch.json");
const port = Number(process.env.RESELL_AGENT_PORT) || LOCAL_PORT;

const app: AppClient = {
  async call(tool, args) {
    const key = await readAgentKey();
    if (!key) throw new AppClosed("Resell Agent has never been opened on this PC.");
    let response: Response;
    try {
      response = await fetch(`http://127.0.0.1:${port}/agent/${tool}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Resell-Agent-Key": key },
        body: JSON.stringify(args),
        signal: AbortSignal.timeout(60_000),
      });
    } catch (error) {
      if ((error as { cause?: { code?: string } }).cause?.code === "ECONNREFUSED") throw new AppClosed("Resell Agent is closed.");
      throw error;
    }
    const body = await response.json().catch(() => ({})) as { error?: string };
    if (!response.ok) throw new Error(body.error ?? `Resell Agent answered HTTP ${response.status}.`);
    return body;
  },
};

/** The decoded text of the first part of this type that is not an attachment. */
function partOf(node: MessageStructureObject | undefined, type: string): string | null {
  if (!node) return null;
  if (node.type === type && node.disposition !== "attachment") return node.part ?? "1";
  for (const child of node.childNodes ?? []) {
    const found = partOf(child, type);
    if (found) return found;
  }
  return null;
}

async function download(client: ImapFlow, uid: number, part: string | null): Promise<string> {
  if (!part) return "";
  const got = await client.download(String(uid), part, { uid: true, maxBytes: 2_000_000 });
  if (!got.content) return "";
  const chunks: Buffer[] = [];
  for await (const chunk of got.content) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

/** Header lines of one name, unfolded. */
function headerValues(raw: Buffer | undefined, name: string): string[] {
  const text = (raw?.toString("utf8") ?? "").replace(/\r?\n[ \t]+/g, " ");
  return text.split(/\r?\n/).filter((line) => line.toLowerCase().startsWith(`${name}:`)).map((line) => line.slice(name.length + 1).trim());
}

const mailbox: Mailbox = {
  async arrivedAfter(after) {
    const client = new ImapFlow({ host: env("SALE_MAIL_HOST") || "imap.gmail.com", port: 993, secure: true, auth: { user, pass: password }, logger: false });
    await client.connect();
    const lock = await client.getMailboxLock(folder, { readOnly: true });
    try {
      const box = client.mailbox;
      if (!box) throw new Error(`The mail folder "${folder}" can't be opened.`);
      const cursor: MailCursor = { uidValidity: String(box.uidValidity), uid: Math.max(0, box.uidNext - 1) };
      const from = Object.values(MAIL_MARKETS).map(({ domain }) => ({ from: domain }));
      let uids: number[];
      if (sinceDays) {
        uids = (await client.search({ since: new Date(Date.now() - sinceDays * 86_400_000), or: from }, { uid: true })) || [];
      } else {
        // The first run starts from now: older mail was dealt with before the watcher existed.
        if (!after || after.uidValidity !== cursor.uidValidity) return { messages: [], cursor };
        if (cursor.uid <= after.uid) return { messages: [], cursor: after };
        uids = ((await client.search({ uid: `${after.uid + 1}:*`, or: from }, { uid: true })) || []).filter((uid) => uid > after.uid);
      }
      const messages: MailMessage[] = [];
      for (const uid of uids) {
        const found = await client.fetchOne(String(uid), { uid: true, envelope: true, bodyStructure: true, headers: ["authentication-results"] }, { uid: true });
        if (!found) continue;
        const sender = found.envelope?.from?.[0]?.address ?? "";
        messages.push({
          id: `${cursor.uidValidity}:${uid}`,
          from: sender,
          subject: found.envelope?.subject ?? "",
          authResults: headerValues(found.headers, "authentication-results"),
          text: await download(client, uid, partOf(found.bodyStructure, "text/plain")),
          html: await download(client, uid, partOf(found.bodyStructure, "text/html")),
        });
      }
      return { messages, cursor };
    } finally {
      lock.release();
      await client.logout().catch(() => undefined);
    }
  },
};

const transport = nodemailer.createTransport({ host: env("SALE_SMTP_HOST") || "smtp.gmail.com", port: 465, secure: true, auth: { user, pass: password } });
const alertTo = env("SALE_ALERT_TO") || user;
const alerts = {
  async send(subject: string, body: string) {
    await transport.sendMail({ from: user, to: alertTo, subject: `[Resell Agent] ${subject}`, text: body });
  },
};

async function look(): Promise<void> {
  const state = sinceDays ? { mail: null, ebaySeeded: true, handled: [] } : await readWatchState(statePath);
  const next = await checkOnce(state, {
    mailbox, app, alerts, dryRun, log,
    endEbay: env("SALE_WATCH_END_EBAY") !== "0",
    ebay: env("SALE_WATCH_EBAY") !== "0",
  });
  // A dry run saves nothing, so the real run still sees the same mail.
  if (!dryRun) await writeWatchState(statePath, next);
}

log(`Watching ${user} (${folder}) every ${seconds} seconds${dryRun ? ", dry run: nothing will change" : ""}.`);
for (;;) {
  try {
    await look();
  } catch (error) {
    // Nothing was saved, so the same mail is looked at again next time.
    log(`Look failed, will retry: ${error instanceof Error ? error.message : error}`);
  }
  if (once) break;
  await new Promise((done) => setTimeout(done, seconds * 1000));
}
