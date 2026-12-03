import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { ExecutionEnvironmentDescriptor } from "./environment.ts";
import {
  applyServerProviderDeltas,
  OtlpEndpointCheckInput,
  resolveEnvironmentMachineKind,
  ServerConfigProviderStatusDeltasPayload,
  ServerObservability,
  ServerProvider,
  ServerProviderModel,
  serverProviderDeltas,
  ServerProviders,
  ServerProviderWorkspaceSnapshot,
  ServerUpsertKeybindingResult,
} from "./server.ts";
import { ServerSettings } from "./settings.ts";

const decodeServerProviderModel = Schema.decodeUnknownSync(ServerProviderModel);
const encodeServerProviderModel = Schema.encodeSync(ServerProviderModel);
const decodeWorkspaceSnapshot = Schema.decodeUnknownSync(ServerProviderWorkspaceSnapshot);
const encodeWorkspaceSnapshot = Schema.encodeSync(ServerProviderWorkspaceSnapshot);

const decodeServerProvider = Schema.decodeUnknownSync(ServerProvider);
const decodeServerProviders = Schema.decodeUnknownSync(ServerProviders);

const baseProviderSnapshot = {
  instanceId: "codex",
  driver: "codex",
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-04-10T00:00:00.000Z",
  models: [],
};

describe("ServerProvider", () => {
  it("preserves installed-version presence through the provider wire codec", () => {
    const encode = Schema.encodeSync(ServerProvider);
    for (const installation of [{}, { installedVersion: null }, { installedVersion: "1.2.3" }]) {
      const decoded = decodeServerProvider({ ...baseProviderSnapshot, ...installation });
      const wire = JSON.parse(JSON.stringify(encode(decoded)));
      expect(wire).toMatchObject({ version: "1.0.0", ...installation });
      expect(Object.hasOwn(wire, "installedVersion")).toBe(
        Object.hasOwn(installation, "installedVersion"),
      );
      expect(decodeServerProvider(wire)).toEqual(decoded);
    }
  });

  it.each([undefined, true, false])("decodes workspace command discovery pending=%s", (pending) => {
    const workspace = {
      cwd: "/workspace/project",
      checkedAt: baseProviderSnapshot.checkedAt,
      slashCommands: [{ name: "compact" }],
      ...(pending === undefined ? {} : { slashCommandsPending: pending }),
      skills: [{ name: "project", path: "/workspace/project/SKILL.md", enabled: true }],
    };
    const parsed = decodeServerProvider({
      ...baseProviderSnapshot,
      workspaceSnapshots: [workspace],
    });
    expect(parsed.workspaceSnapshots).toEqual([workspace]);
  });

  it("defaults capability arrays when decoding provider snapshots", () => {
    const parsed = decodeServerProvider({
      instanceId: "codex",
      driver: "codex",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: {
        status: "authenticated",
      },
      checkedAt: "2026-04-10T00:00:00.000Z",
      supportedRuntimeModes: ["approval-required", "future-mode", "full-access"],
      models: [],
    });

    expect(parsed.slashCommands).toEqual([]);
    expect(parsed.skills).toEqual([]);
    expect(parsed.supportedRuntimeModes).toEqual(["approval-required", "full-access"]);
    expect(parsed.versionAdvisory).toBeUndefined();
    expect(parsed.updateState).toBeUndefined();
  });

  it("defaults one-click update support when decoding older advisory snapshots", () => {
    const parsed = decodeServerProvider({
      instanceId: "codex",
      driver: "codex",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: {
        status: "authenticated",
      },
      checkedAt: "2026-04-10T00:00:00.000Z",
      models: [],
      versionAdvisory: {
        status: "behind_latest",
        currentVersion: "1.0.0",
        latestVersion: "1.0.1",
        updateCommand: "npm install -g @openai/codex@latest",
        checkedAt: "2026-04-10T00:00:00.000Z",
        message: "Update available.",
      },
    });

    expect(parsed.versionAdvisory?.canUpdate).toBe(false);
  });

  it("decodes continuation group metadata", () => {
    const parsed = decodeServerProvider({
      instanceId: "codex_personal",
      driver: "codex",
      continuation: { groupKey: "codex:home:/Users/julius/.codex" },
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: {
        status: "authenticated",
      },
      checkedAt: "2026-04-10T00:00:00.000Z",
      models: [],
    });

    expect(parsed.continuation?.groupKey).toBe("codex:home:/Users/julius/.codex");
  });

  it("decodes optional legacy model metadata", () => {
    const parsed = decodeServerProvider({
      instanceId: "codex",
      driver: "codex",
      enabled: true,
      installed: true,
      version: "1.0.0",
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-04-10T00:00:00.000Z",
      models: [
        {
          slug: "gpt-5.4",
          name: "GPT-5.4",
          isCustom: false,
          isLegacy: true,
          capabilities: null,
        },
      ],
    });

    expect(parsed.models[0]?.isLegacy).toBe(true);
  });

  it("round-trips optional model pricing estimates", () => {
    const parsed = decodeServerProvider({
      ...baseProviderSnapshot,
      models: [
        {
          slug: "acme-fable-5",
          name: "Acme Fable 5",
          isCustom: false,
          capabilities: null,
          pricing: {
            inputCostPerMillionTokens: 10,
            outputCostPerMillionTokens: 50,
            cacheReadCostPerMillionTokens: 1,
            cacheWriteCostPerMillionTokens: 20,
            costSource: "modelPriced",
            fetchedAt: "2026-10-01T00:00:00.000Z",
          },
        },
      ],
    });

    expect(parsed.models[0]?.pricing).toEqual({
      inputCostPerMillionTokens: 10,
      outputCostPerMillionTokens: 50,
      cacheReadCostPerMillionTokens: 1,
      cacheWriteCostPerMillionTokens: 20,
      costSource: "modelPriced",
      fetchedAt: "2026-10-01T00:00:00.000Z",
    });
  });

  it("leaves model pricing undefined for servers that do not send it", () => {
    const parsed = decodeServerProvider({
      ...baseProviderSnapshot,
      models: [
        {
          slug: "acme-fable-5",
          name: "Acme Fable 5",
          isCustom: false,
          capabilities: null,
        },
      ],
    });

    expect(parsed.models[0]?.pricing).toBeUndefined();
  });
});

describe("ServerProviderWorkspaceSnapshot.agents", () => {
  const baseSnapshot = {
    cwd: "/workspace/project",
    checkedAt: "2026-04-10T00:00:00.000Z",
    slashCommands: [],
    skills: [],
  };

  it("leaves agents absent for snapshots without a roster", () => {
    const parsed = decodeWorkspaceSnapshot(baseSnapshot);

    expect(parsed.agents).toBeUndefined();
    expect(parsed.agentCurrentValue).toBeUndefined();
  });

  it("round-trips a directory-scoped agent roster", () => {
    const parsed = decodeWorkspaceSnapshot({
      ...baseSnapshot,
      agents: [
        { id: "build", label: "Build", isDefault: true },
        { id: "orchestrator", label: "Orchestrator" },
      ],
      agentCurrentValue: "build",
    });

    expect(encodeWorkspaceSnapshot(parsed)).toEqual({
      ...baseSnapshot,
      agents: [
        { id: "build", label: "Build", isDefault: true },
        { id: "orchestrator", label: "Orchestrator" },
      ],
      agentCurrentValue: "build",
    });
  });
});

describe("ServerProviderModel.pricing", () => {
  const bareModel = {
    slug: "gpt-5.4",
    name: "GPT-5.4",
    isCustom: false,
    capabilities: null,
  };

  it("decodes models without pricing as unpriced", () => {
    const parsed = decodeServerProviderModel(bareModel);

    expect(parsed.pricing).toBeUndefined();
  });

  it("decodes full pricing and round-trips through encoding", () => {
    const parsed = decodeServerProviderModel({
      ...bareModel,
      pricing: {
        inputCostPerMillionTokens: 15,
        outputCostPerMillionTokens: 75,
        cacheReadCostPerMillionTokens: 1.5,
        cacheWriteCostPerMillionTokens: 18.75,
        costSource: "modelPriced",
        fetchedAt: "2026-10-01T00:00:00.000Z",
      },
    });

    expect(parsed.pricing).toEqual({
      inputCostPerMillionTokens: 15,
      outputCostPerMillionTokens: 75,
      cacheReadCostPerMillionTokens: 1.5,
      cacheWriteCostPerMillionTokens: 18.75,
      costSource: "modelPriced",
      fetchedAt: "2026-10-01T00:00:00.000Z",
    });
    expect(decodeServerProviderModel(encodeServerProviderModel(parsed))).toEqual(parsed);
  });

  it("rejects negative rates", () => {
    expect(() =>
      decodeServerProviderModel({
        ...bareModel,
        pricing: {
          inputCostPerMillionTokens: -1,
          outputCostPerMillionTokens: 15,
          costSource: "modelPriced",
        },
      }),
    ).toThrow();
  });
});

describe("provider status deltas", () => {
  it("send a provider's lists only when they change and rebuild the full list", () => {
    const codex = decodeServerProvider({
      ...baseProviderSnapshot,
      models: [{ slug: "gpt", name: "GPT", isCustom: false, capabilities: null }],
      slashCommands: [{ name: "compact" }],
      skills: [{ name: "review", path: "/skills/review", enabled: true }],
    });
    const claude = decodeServerProvider({ ...baseProviderSnapshot, instanceId: "claudeAgent" });
    const previous = [codex];
    const next = [
      claude,
      { ...codex, checkedAt: "2026-04-10T00:05:00.000Z", skills: [], message: "Checked" },
    ];

    const deltas = serverProviderDeltas(previous, next);
    // Unchanged lists stay home; a provider the reader never saw travels whole.
    expect(deltas[0]).toEqual(claude);
    expect(deltas[1]).not.toHaveProperty("models");
    expect(deltas[1]).not.toHaveProperty("slashCommands");
    expect(deltas[1]).toMatchObject({ skills: [], message: "Checked" });

    const codec = Schema.toCodecJson(ServerConfigProviderStatusDeltasPayload);
    const wire = JSON.parse(JSON.stringify(Schema.encodeSync(codec)({ providers: deltas })));
    const received = Schema.decodeUnknownSync(codec)(wire).providers;
    // A decoding default would turn the absent slash commands into an empty list.
    expect(received[1]).not.toHaveProperty("slashCommands");
    expect(applyServerProviderDeltas(previous, received)).toEqual(next);
    // Without the provider the delta builds on, its lists are unknown.
    expect(applyServerProviderDeltas([], received)).toEqual([claude]);
  });
});

describe("server config forward compatibility", () => {
  it("drops providers this build cannot decode instead of failing the whole array", () => {
    const decodedBase = decodeServerProvider(baseProviderSnapshot);

    const parsed = decodeServerProviders([
      baseProviderSnapshot,
      { ...baseProviderSnapshot, instanceId: "future", status: "some-future-status" },
    ]);

    expect(parsed).toEqual([decodedBase]);
  });

  it("drops usage windows this build cannot decode instead of failing the provider", () => {
    const parsed = decodeServerProvider({
      ...baseProviderSnapshot,
      usageLimits: {
        checkedAt: "2026-04-10T00:00:00.000Z",
        windows: [
          { id: "primary", kind: "session", label: "Session", usedPercent: 12 },
          { id: "future", kind: "some-future-kind", label: "Future", usedPercent: 1 },
          { id: "bad", kind: "weekly", label: "Weekly", usedPercent: 120 },
        ],
      },
    });

    expect(parsed.usageLimits?.windows).toEqual([
      { id: "primary", kind: "session", label: "Session", usedPercent: 12 },
    ]);
  });
});

describe("ServerObservability", () => {
  const decodeServerObservability = Schema.decodeUnknownSync(ServerObservability);

  it("rejects an unknown endpoint source", () => {
    expect(() =>
      decodeServerObservability({
        logsDirectoryPath: "/tmp/t3/logs",
        localTracingEnabled: true,
        otlpTracesUrl: "https://collector.example.com/v1/traces",
        otlpTracesSource: "cli",
        otlpTracesEnabled: true,
        otlpMetricsEnabled: false,
      }),
    ).toThrow();
  });
});

describe("resolveEnvironmentMachineKind", () => {
  const decodeDescriptor = Schema.decodeUnknownSync(ExecutionEnvironmentDescriptor);
  const decodeSettings = Schema.decodeUnknownSync(ServerSettings);
  const descriptor = (platform: Record<string, unknown>) =>
    decodeDescriptor({
      environmentId: "env-1",
      label: "Box",
      platform: { os: "linux", arch: "x64", ...platform },
      serverVersion: "1.0.0",
      capabilities: {},
    });

  it("prefers the user's pick over what the server detected", () => {
    expect(
      resolveEnvironmentMachineKind({
        environment: descriptor({ machine: "mac-mini" }),
        settings: decodeSettings({ environmentIcon: "laptop" }),
      }),
    ).toBe("laptop");
  });

  it("drops a machine kind this build does not know instead of failing the descriptor", () => {
    const parsed = descriptor({ machine: "toaster" });

    expect(parsed.platform.machine).toBeUndefined();
    expect(
      resolveEnvironmentMachineKind({ environment: parsed, settings: decodeSettings({}) }),
    ).toBe("server");
  });
});

describe("OtlpEndpointCheckInput", () => {
  const decode = Schema.decodeUnknownSync(OtlpEndpointCheckInput);

  it("accepts HTTP receivers only", () => {
    expect(decode({ signal: "traces", url: "https://collector.example.com/v1/traces" }).url).toBe(
      "https://collector.example.com/v1/traces",
    );
    for (const url of ["data:text/plain,ok", "file:///etc/hosts", "collector:4318/v1/traces"]) {
      expect(() => decode({ signal: "traces", url })).toThrow();
    }
  });
});
