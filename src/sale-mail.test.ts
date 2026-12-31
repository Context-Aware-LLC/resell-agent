// Reading sale emails: who really sent it, whether it is a sale, and what names the item. No network.
import assert from "node:assert";
import { test } from "node:test";
import { htmlToText, readSaleMail, sentBy, type MailMessage } from "./sale-mail.js";

const passed = (domain: string) => [`mx.google.com; dkim=pass header.i=@${domain} header.s=s1; spf=pass smtp.mailfrom=bounce.${domain}; dmarc=pass (p=REJECT) header.from=${domain}`];
const mail = (over: Partial<MailMessage> = {}): MailMessage => ({
  id: "1:10", from: "noreply@depop.com", subject: "You sold an item!", authResults: passed("depop.com"),
  text: "Nice one! Your item sold.\nVintage Levi's 501 jeans\nTotal $42.00\nOrder number: 123456789\nhttps://www.depop.com/products/samseller-vintage-levis-501/?utm=mail",
  html: "", ...over,
});

test("only mail the marketplace itself sent counts", () => {
  assert.equal(sentBy(mail(), "depop.com"), true);
  assert.equal(sentBy(mail({ from: "Depop <noreply@mail.depop.com>", authResults: passed("mail.depop.com") }), "depop.com"), true, "a subdomain of its own");
  assert.equal(sentBy(mail({ authResults: ["mx.google.com; dkim=fail header.i=@depop.com; dmarc=fail header.from=depop.com"] }), "depop.com"), false, "spoofed");
  assert.equal(sentBy(mail({ authResults: [] }), "depop.com"), false, "nothing was checked");
  assert.equal(sentBy(mail({ from: "noreply@depop.com.evil.example", authResults: passed("depop.com.evil.example") }), "depop.com"), false, "a look-alike domain");
  assert.equal(sentBy(mail({ authResults: passed("notdepop.com") }), "depop.com"), false, "signed by another domain");
  assert.equal(sentBy(mail({ from: "me@gmail.com", authResults: passed("gmail.com") }), "depop.com"), false, "forwarded by Sam");
});

test("a sale email gives the marketplace, the listing link, the order and the item's name", () => {
  const sale = readSaleMail(mail());
  assert.ok(sale);
  assert.equal(sale.marketplace, "depop");
  assert.deepEqual(sale.listingLinks, ["https://www.depop.com/products/samseller-vintage-levis-501"]);
  assert.equal(sale.orderNumber, "123456789");
  assert.equal(sale.price, 42);
  assert.ok(sale.queries.includes("Vintage Levi's 501 jeans"));
});

test("the item named in the subject is the first thing matched", () => {
  const sale = readSaleMail(mail({
    from: "orders@poshmark.com", authResults: passed("poshmark.com"),
    subject: "Congratulations! You just sold Coach Leather Tote Bag", text: "", html: "<p>Order #PM8812ab</p><a href=\"https://poshmark.com/listing/Coach-Leather-Tote-65a1b2\">View</a>",
  }));
  assert.ok(sale);
  assert.equal(sale.marketplace, "poshmark");
  assert.equal(sale.queries[0], "Coach Leather Tote Bag");
  assert.equal(sale.orderNumber, "PM8812AB");
  assert.deepEqual(sale.listingLinks, ["https://poshmark.com/listing/Coach-Leather-Tote-65a1b2"]);
});

test("mail that is not a sale is left alone", () => {
  for (const subject of ["Someone liked your item", "You have a new offer on your item", "Your sold item was delivered", "Price drop on items you liked", "Weekly digest"]) {
    assert.equal(readSaleMail(mail({ subject })), null, subject);
  }
  assert.equal(readSaleMail(mail({ authResults: [] })), null, "unverified sender");
  assert.equal(readSaleMail(mail({ from: "seller@ebay.com", authResults: passed("ebay.com") })), null, "eBay comes from its order API");
});

test("an order number needs a digit, and links elsewhere are not listings", () => {
  const sale = readSaleMail(mail({ text: "Item sold\nYour order is confirmed\nhttps://www.depop.com/help/selling\nhttps://evil.example/products/x" }));
  assert.ok(sale);
  assert.equal(sale.orderNumber, null);
  assert.deepEqual(sale.listingLinks, []);
});

test("HTML mail is read as text", () => {
  assert.equal(htmlToText("<style>p{}</style><p>Levi&#39;s&nbsp;501</p><p>Size 32</p>"), "Levi's 501\nSize 32");
});
