// Stands in for Listing Prep's prep_worker.py: same JSON lines, behavior taken from the photo's name.
import { createInterface } from "node:readline";

const say = (message) => process.stdout.write(JSON.stringify(message) + "\n");
say({ ready: true });
let busy = false;
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (busy) say({ id: request.id, ok: false, error: "two cuts at once" });
  if (request.photo.includes("die")) {
    console.error("loading\nCUDA out of memory");
    process.exit(3);
  }
  if (request.photo.includes("hang")) {
    busy = true;
    continue;
  }
  if (request.photo.includes("fail")) {
    say({ id: request.id, ok: false, error: "No subject detected. Check this photo." });
    continue;
  }
  busy = true;
  setTimeout(() => {
    busy = false;
    // The note reports what arrived, so the tests can see the process and the request.
    say({ id: request.id, ok: true, crop: request.crop, suggested: [1, 2, 3, 4], note: `${process.pid} ${request.photo} ${request.model} ${request.refine} ${request.manual}` });
  }, 20);
}
