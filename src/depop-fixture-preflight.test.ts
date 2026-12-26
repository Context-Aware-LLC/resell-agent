// The "preflight" sections of depop-fixture.test.ts, in their own process so they run beside the others.
process.env.DEPOP_FIXTURE_PART = "preflight";
await import("./depop-fixture.test.js");
export {};
