// The "window-close" sections of depop-fixture.test.ts, in their own process so they run beside the others.
process.env.DEPOP_FIXTURE_PART = "window-close";
await import("./depop-fixture.test.js");
export {};
