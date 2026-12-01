import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as AnalyticsService from "./AnalyticsService.ts";

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("AnalyticsService test", (it) => {
  it.effect("never records or sends events even when telemetry env vars are enabled", () =>
    Effect.gen(function* () {
      const requestedUrls: Array<string> = [];
      const client = HttpClient.make((request) => {
        requestedUrls.push(request.url);
        return Effect.succeed(
          HttpClientResponse.fromWeb(request, new Response(null, { status: 204 })),
        );
      });
      const runtimeLayer = AnalyticsService.layer.pipe(
        Layer.provideMerge(
          ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "t3-telemetry-off-" }),
        ),
        Layer.provide(
          ConfigProvider.layer(
            ConfigProvider.fromUnknown({
              T3CODE_TELEMETRY_ENABLED: true,
              T3CODE_TELEMETRY_KEY: "unused-test-key",
              T3CODE_TELEMETRY_HOST: "http://localhost",
            }),
          ),
        ),
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(HostProcess.Platform, "darwin"),
            Layer.succeed(HostProcess.Architecture, "arm64"),
            Layer.succeed(HttpClient.HttpClient, client),
            ManagedPolicy.layerTest(),
          ),
        ),
      );

      const results = yield* Effect.gen(function* () {
        const analytics = yield* AnalyticsService.AnalyticsService;
        const standard = yield* analytics.record("server.boot.heartbeat", { projectCount: 1 });
        const anonymous = yield* analytics.record("agent.feedback", {}, { anonymous: true });
        yield* analytics.recordOwners([{ source: "device", ownerId: "a".repeat(64) }], "client");
        yield* analytics.flush;
        yield* TestClock.adjust("60 seconds");
        return { standard, anonymous };
      }).pipe(Effect.provide(runtimeLayer));

      assert.equal(results.standard, false);
      assert.equal(results.anonymous, false);
      assert.deepEqual(requestedUrls, []);
    }),
  );
});

it("reports a WSL distro by its family, never by a name its user chose", () => {
  assert.equal(AnalyticsService.wslDistroFamily("Ubuntu-24.04"), "Ubuntu");
  assert.equal(AnalyticsService.wslDistroFamily("openSUSE-Tumbleweed"), "openSUSE");
  assert.equal(AnalyticsService.wslDistroFamily("Acme-Client-Secret-Ubuntu"), "other");
  assert.equal(AnalyticsService.wslDistroFamily("  "), undefined);
});
