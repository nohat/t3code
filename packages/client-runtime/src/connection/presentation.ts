import type { ServerConfig } from "@t3tools/contracts";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Option from "effect/Option";
import { mFallback, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { type MarkedText, resolveMarkedText } from "../errors/translatable.ts";
import type { ConnectionCatalogEntry } from "./catalog.ts";
import type {
  ConnectionAttemptError,
  ConnectionTarget,
  SupervisorConnectionState,
} from "./model.ts";
import { connectionRouteId, connectionRoutes, routeHttpBaseUrl } from "./routes.ts";

export type EnvironmentConnectionPhase =
  | "available"
  | "offline"
  | "connecting"
  | "reconnecting"
  | "connected"
  | "error"
  | "unsupported";

/**
 * A coarse category for the latest connection failure, so every surface can
 * turn the same underlying reason into one actionable sentence. `network` and
 * `unreachable` are distinct because the fix differs: a device with no
 * connectivity is not the same as a device that cannot reach a host.
 */
export type ConnectionFailureKind =
  | "offline"
  | "network"
  | "unreachable"
  | "authentication"
  | "permission"
  | "configuration"
  | "unsupported"
  | "unknown";

export interface EnvironmentConnectionPresentation {
  readonly phase: EnvironmentConnectionPhase;
  readonly error: string | null;
  /** `error` as marked text, when the failure carries it. Read both through `connectionErrorText`. */
  readonly i18nError?: MarkedText;
  readonly traceId: string | null;
  /** Category of the latest failure when one is known, for actionable guidance. */
  readonly failureKind?: ConnectionFailureKind | null;
  /**
   * Set while reconnecting because the host has not approved this device yet. `error` then
   * says where to approve it and shows the code, and is not a failure.
   */
  readonly awaitingApproval?: true;
}

export interface ConnectionStatusOptions {
  /** Environment label used to name the target in actionable messages. */
  readonly label?: string | null;
}

/**
 * Provider statuses are pushed every few minutes with fresh `checkedAt` stamps, and every root
 * coordinator reads environment presentations. Leaving them out keeps a presentation stable
 * across those pushes; provider readers subscribe to the server's providers atom instead.
 */
export type EnvironmentServerConfig = Omit<ServerConfig, "providers">;

export interface EnvironmentPresentation {
  readonly entry: ConnectionCatalogEntry;
  readonly connection: EnvironmentConnectionPresentation;
  readonly serverConfig: EnvironmentServerConfig | null;
  /** See `SupervisorConnectionState.refusedRouteIds`. */
  readonly refusedRouteIds: ReadonlyArray<string>;
}

function failureError(
  failure: SupervisorConnectionState["lastFailure"],
): Pick<EnvironmentConnectionPresentation, "error" | "i18nError" | "traceId"> {
  return {
    error: failure?.message ?? null,
    ...(failure?.i18nMessage !== undefined ? { i18nError: failure.i18nMessage } : {}),
    traceId: failure?.traceId ?? null,
  };
}

function failureKindFromError(error: ConnectionAttemptError | null): ConnectionFailureKind | null {
  if (error === null) {
    return null;
  }
  if (error._tag === "ConnectionBlockedError") {
    switch (error.reason) {
      case "authentication":
        return "authentication";
      case "permission":
        return "permission";
      case "configuration":
        return "configuration";
      case "unsupported":
        return "unsupported";
    }
  }
  switch (error.reason) {
    case "network":
      return "network";
    case "timeout":
    case "transport":
    case "endpoint-unavailable":
    case "relay-unavailable":
    case "remote-unavailable":
      return "unreachable";
    // The cloud sign-in is still loading; nothing for the user to act on yet.
    case "session-pending":
    // Waiting on the host's approval is presented on its own, not as a failure.
    case "approval-pending":
      return null;
  }
}

export function presentConnectionState(
  state: SupervisorConnectionState,
): EnvironmentConnectionPresentation {
  const failureKind = failureKindFromError(state.lastFailure);
  if (
    (state.phase === "connecting" || state.phase === "backoff") &&
    state.lastFailure?.reason === "approval-pending"
  ) {
    return {
      phase: "reconnecting",
      ...failureError(state.lastFailure),
      awaitingApproval: true,
    };
  }
  switch (state.phase) {
    case "available":
      return { phase: "available", error: null, traceId: null, failureKind: null };
    case "offline":
      return { phase: "offline", error: null, traceId: null, failureKind: "offline" };
    case "connecting":
      return {
        phase: state.attempt <= 1 && state.lastFailure === null ? "connecting" : "reconnecting",
        ...failureError(state.lastFailure),
        failureKind,
      };
    case "connected":
      return { phase: "connected", error: null, traceId: null, failureKind: null };
    case "backoff":
      return {
        phase: "reconnecting",
        ...failureError(state.lastFailure),
        failureKind,
      };
    case "blocked":
      return {
        phase: state.lastFailure?.reason === "unsupported" ? "unsupported" : "error",
        ...failureError(state.lastFailure),
        failureKind,
      };
  }
}

function connectionTargetName(options?: ConnectionStatusOptions): string {
  const label = options?.label?.trim();
  return label !== undefined && label.length > 0 ? label : "the environment";
}

function effectiveFailureKind(
  connection: EnvironmentConnectionPresentation,
): ConnectionFailureKind | null {
  if (connection.failureKind != null) {
    return connection.failureKind;
  }
  if (connection.phase === "offline") {
    return "offline";
  }
  if (connection.phase === "unsupported") {
    return "unsupported";
  }
  return null;
}

/**
 * Which side needs the update. The compatibility check names it in the failure detail: an older
 * client is told to update the app, a client ahead of its host is told to update the server
 * (`serverUpdateRequired`). Only a failure without that detail falls back to the generic sentence.
 */
function unsupportedGuidance(
  connection: EnvironmentConnectionPresentation,
  resolve: M = mFallback,
): string {
  const detail = connectionErrorText(connection, resolve)?.trim();
  return detail !== undefined && detail.length > 0
    ? detail
    : "This app can't connect to this environment. Update the app to continue.";
}

/**
 * One actionable sentence describing what went wrong and what to try. Returns
 * null while a connection is healthy or newly connecting (no failure yet).
 */
export function connectionFailureGuidance(
  connection: EnvironmentConnectionPresentation,
  options?: ConnectionStatusOptions,
  resolve: M = mFallback,
): string | null {
  const name = connectionTargetName(options);
  switch (effectiveFailureKind(connection)) {
    case "offline":
      return "You're offline. Check your Wi-Fi or cellular connection, then reconnect.";
    case "network":
      return `Your network can't reach ${name}. Check your Wi-Fi or VPN, then reconnect.`;
    case "unreachable":
      return `Can't reach ${name}. Check your network or VPN, then reconnect.`;
    case "authentication":
      return `Can't sign in to ${name}. Reconnect and sign in again.`;
    case "permission":
      return `You don't have permission to reach ${name}. Check your account access.`;
    case "configuration":
      return `Can't connect to ${name}. Check its connection settings.`;
    case "unsupported":
      return unsupportedGuidance(connection, resolve);
    case "unknown":
    case null:
      return null;
  }
}

/** The connection's error in the active language, or null when it has none. */
export function connectionErrorText(
  connection: Pick<EnvironmentConnectionPresentation, "error" | "i18nError">,
  resolve: M = mFallback,
): string | null {
  if (connection.error === null) return null;
  return connection.i18nError !== undefined
    ? resolveMarkedText(connection.i18nError, resolve)
    : connection.error;
}

export function connectionStatusText(
  connection: EnvironmentConnectionPresentation,
  resolve: M = mFallback,
  options?: ConnectionStatusOptions,
): string {
  const name = connectionTargetName(options);
  const error = connectionErrorText(connection, resolve);
  switch (connection.phase) {
    case "available":
      return resolve(msg({ context: "connection status" })`Available`);
    case "offline":
      return "You're offline";
    case "connecting":
      return `Connecting to ${name}...`;
    case "reconnecting":
      if (connection.awaitingApproval) {
        return error ?? resolve(msg("Waiting for approval on the host"));
      }
      return (
        connectionFailureGuidance(connection, options, resolve) ?? `Reconnecting to ${name}...`
      );
    case "connected":
      return resolve(msg({ context: "connection status" })`Connected`);
    case "unsupported":
      return unsupportedGuidance(connection, resolve);
    case "error":
      return connectionFailureGuidance(connection, options, resolve) ?? `Can't connect to ${name}.`;
  }
}

export function connectionStatusTitle(
  connection: EnvironmentConnectionPresentation,
  resolve: M = mFallback,
  options?: ConnectionStatusOptions,
): string {
  if (connection.awaitingApproval) {
    return resolve(msg("Waiting for approval"));
  }
  const name = connectionTargetName(options);
  switch (connection.phase) {
    case "available":
      return resolve(msg({ context: "connection status" })`Available`);
    case "offline":
      return "You're offline";
    case "connecting":
      return `Connecting to ${name}...`;
    case "reconnecting":
      return `Reconnecting to ${name}...`;
    case "connected":
      return resolve(msg({ context: "connection status" })`Connected`);
    case "unsupported":
      return resolve(msg("Client not supported"));
    case "error":
      return `Can't connect to ${name}`;
  }
}

/**
 * The T3 Connect address wins whenever it is known: it works for agents anywhere, while the
 * connected route is often a LAN or loopback address. SSH routes ride a local forward that
 * disappears with the client, so they have no stable address.
 */
export function environmentMcpUrl(input: {
  readonly entry: ConnectionCatalogEntry;
  readonly relayHttpBaseUrl?: string | undefined;
  readonly connectedTarget?: ConnectionTarget | null | undefined;
}): string | null {
  const relayMcpUrl = input.relayHttpBaseUrl ? mcpUrlFromBase(input.relayHttpBaseUrl) : null;
  if (relayMcpUrl !== null) return relayMcpUrl;
  const connectedRouteId = input.connectedTarget ? connectionRouteId(input.connectedTarget) : null;
  const routes = connectionRoutes(input.entry);
  const connectedRoute = routes.find(
    (route) => connectionRouteId(route.target) === connectedRouteId,
  );
  for (const route of connectedRoute ? [connectedRoute, ...routes] : routes) {
    const httpBaseUrl = routeHttpBaseUrl(route);
    const mcpUrl = httpBaseUrl === null ? null : mcpUrlFromBase(httpBaseUrl);
    if (mcpUrl !== null) return mcpUrl;
  }
  return null;
}

/**
 * The MCP address for the environment this app runs. Agents only sign in over https or
 * loopback, so a plain-http LAN address is not offered.
 */
export function localEnvironmentMcpUrl(input: {
  readonly entry: ConnectionCatalogEntry;
}): string | null {
  const mcpUrl = environmentMcpUrl({ entry: input.entry });
  return mcpUrl !== null && isAgentSignInMcpUrl(mcpUrl) ? mcpUrl : null;
}

function isAgentSignInMcpUrl(mcpUrl: string): boolean {
  const url = new URL(mcpUrl);
  return url.protocol === "https:" || isLocalLoopbackHost(url.hostname);
}

function mcpUrlFromBase(httpBaseUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(httpBaseUrl);
  } catch {
    return null;
  }
  url.pathname = "/mcp";
  url.search = "";
  url.hash = "";
  return url.toString();
}

export function connectionCatalogDisplayUrl(entry: ConnectionCatalogEntry): string | null {
  switch (entry.target._tag) {
    case "PrimaryConnectionTarget":
      return entry.target.httpBaseUrl;
    case "RelayConnectionTarget":
      return null;
    case "BearerConnectionTarget":
      return Option.isSome(entry.profile) && entry.profile.value._tag === "BearerConnectionProfile"
        ? entry.profile.value.httpBaseUrl
        : null;
    case "SshConnectionTarget":
      return Option.isSome(entry.profile) && entry.profile.value._tag === "SshConnectionProfile"
        ? `${entry.profile.value.target.username}@${entry.profile.value.target.hostname}`
        : null;
  }
}
