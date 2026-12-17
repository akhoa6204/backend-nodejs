import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test, { afterEach } from "node:test";
import { startMaintenanceScheduleScheduler } from "../src/jobs/maintenance-schedule.job.js";
import {
  resetBookingNoShowSchedulerForTests,
  runBookingNoShowSweep,
  startBookingNoShowScheduler,
} from "../src/jobs/booking-no-show.job.js";
import {
  resetBookingOverdueSchedulerForTests,
  runBookingOverdueSweep,
  startBookingOverdueScheduler,
} from "../src/jobs/booking-overdue.job.js";
import {
  resetPaymentExpirationSchedulerForTests,
  runPaymentExpirationSweep,
  startPaymentExpirationScheduler,
} from "../src/jobs/payment-expiration.job.js";

const silentLogger = { debug() {}, info() {}, warn() {}, error() {} };
const resets = [
  resetBookingNoShowSchedulerForTests,
  resetBookingOverdueSchedulerForTests,
  resetPaymentExpirationSchedulerForTests,
];

afterEach(() => resets.forEach((reset) => reset()));

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const runners = [
  {
    name: "Booking no-show",
    run: runBookingNoShowSweep,
    client: (findMany) => ({ booking: { findMany }, $transaction() {} }),
    options: { graceMinutes: 15 },
  },
  {
    name: "Booking overdue",
    run: runBookingOverdueSweep,
    client: (findMany) => ({ booking: { findMany }, $transaction() {} }),
    options: {},
  },
  {
    name: "Payment expiration",
    run: runPaymentExpirationSweep,
    client: (findMany) => ({ payment: { findMany }, $transaction() {} }),
    options: {},
  },
];

for (const runner of runners) {
  test(`${runner.name} shares one in-process sweep`, async () => {
    const gate = deferred();
    let queries = 0;
    const client = runner.client(async () => {
      queries += 1;
      await gate.promise;
      return [];
    });
    const first = runner.run({ client, logger: silentLogger, ...runner.options });
    const second = runner.run({ client, logger: silentLogger, ...runner.options });
    assert.equal(first, second);
    gate.resolve();
    await first;
    assert.equal(queries, 1);
  });

  test(`${runner.name} clears single-flight state after rejection`, async () => {
    const failure = runner.run({
      client: runner.client(async () => { throw new Error("expected test failure"); }),
      logger: silentLogger,
      ...runner.options,
    });
    await assert.rejects(failure, /expected test failure/);
    const result = await runner.run({
      client: runner.client(async () => []),
      logger: silentLogger,
      ...runner.options,
    });
    assert.equal(result.candidates, 0);
  });
}

test("server is the sole explicit scheduler bootstrap and app import is timer-free", async () => {
  const [server, app, routes] = await Promise.all([
    readFile(new URL("../src/server.js", import.meta.url), "utf8"),
    readFile(new URL("../src/app.js", import.meta.url), "utf8"),
    readFile(new URL("../src/routes/index.js", import.meta.url), "utf8"),
  ]);
  for (const start of [
    "startBookingNoShowScheduler",
    "startBookingOverdueScheduler",
    "startPaymentExpirationScheduler",
    "startMaintenanceScheduleScheduler",
  ]) {
    assert.equal(server.match(new RegExp(`${start}\\(\\)`, "g"))?.length, 1, start);
    assert.equal(app.includes(start), false, start);
    assert.equal(routes.includes(start), false, start);
  }
});

test("starting each scheduler twice registers exactly one cron task", () => {
  const calls = [];
  const task = { stop() {} };
  const cronLibrary = { schedule: (...args) => { calls.push(args); return task; } };
  const options = { cronLibrary, logger: silentLogger };
  for (const start of [
    startBookingNoShowScheduler,
    startBookingOverdueScheduler,
    startPaymentExpirationScheduler,
    startMaintenanceScheduleScheduler,
  ]) {
    assert.equal(start(options), task);
    assert.equal(start(options), task);
  }
  assert.equal(calls.length, 4);
});

test("jobs delegate to owning features and feature modules never import jobs", async () => {
  const jobsDirectory = new URL("../src/jobs/", import.meta.url);
  const jobFiles = (await readdir(jobsDirectory)).filter((name) => name.endsWith(".js"));
  const jobSources = await Promise.all(
    jobFiles.map((name) => readFile(new URL(name, jobsDirectory), "utf8")),
  );
  assert.equal(jobSources.length, 5);
  assert.match(jobSources.join("\n"), /\.\.\/services\/maintenance-schedule\.service\.js/);
  assert.match(jobSources.join("\n"), /\.\.\/services\/booking\/expiration\.service\.js/);
  assert.match(jobSources.join("\n"), /\.\.\/services\/payment\/expiration\.service\.js/);
  assert.match(jobSources.join("\n"), /\.\.\/services\/guest-email\.service\.js/);
  for (const source of jobSources) {
    assert.doesNotMatch(source, /(?:client|prisma)\.(?:booking|payment|invoice|room|housekeepingTask)\./);
    assert.doesNotMatch(source, /\$transaction|FOR UPDATE/);
    assert.doesNotMatch(source, /status:\s*"(?:PENDING|CONFIRMED|FAILED|NO_SHOW|OVERDUE)"/);
  }

  for (const layer of ["controllers", "services", "services/booking", "services/payment", "routes"]) {
    const directory = new URL(`../src/${layer}/`, import.meta.url);
    const files = (await readdir(directory)).filter((name) => name.endsWith(".js"));
    const sources = await Promise.all(files.map((name) => readFile(new URL(name, directory), "utf8")));
    assert.equal(sources.some((source) => /from ["'][^"']*jobs\//.test(source)), false, layer);
  }
});
