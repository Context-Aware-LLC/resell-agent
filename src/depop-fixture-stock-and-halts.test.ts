// The "stock-and-halts" sections of depop-fixture.test.ts, in their own process so they run beside the others.
process.env.DEPOP_FIXTURE_PART = "stock-and-halts";
await import("./depop-fixture.test.js");
export {};
