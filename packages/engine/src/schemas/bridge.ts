/**
 * The VS Code bridge: postMessage between the webview and the extension host (packages/vscode/src/bridge.ts).
 * Part of the wire contract re-exported by ../schemas.ts; its conventions apply here.
 */
import { z } from "zod";

// ---------------------------------------------------------------------------------------------------------
// The VS Code bridge (postMessage between the webview and the extension host; packages/vscode/src/bridge.ts)
// ---------------------------------------------------------------------------------------------------------

/** Webview → host: one API request. Never carries a GitHub token; an apply's `confirm` is stripped by the host. */
export const BridgeRequestSchema = z
  .object({
    type: z.literal("githubai.request"),
    id: z.string().min(1).max(64),
    method: z.enum(["GET", "POST"]),
    path: z.string().startsWith("/"),
    headers: z.record(z.string(), z.string()).optional(),
    body: z.string().optional(),
  })
  .meta({ id: "BridgeRequest" });

/** Webview → host: a platform capability (web/src/platform.ts). */
export const BridgePlatformRequestSchema = z
  .object({
    type: z.literal("githubai.platform"),
    id: z.string().min(1).max(64),
    op: z.enum(["openExternal", "copy"]),
    url: z.string().optional(),
    text: z.string().optional(),
  })
  .meta({ id: "BridgePlatformRequest" });

export const BridgeInboundSchema = z.discriminatedUnion("type", [BridgeRequestSchema, BridgePlatformRequestSchema]);

/** Host → webview: the response to one request, the result of a platform call, or an event. */
export const BridgeOutboundSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("githubai.response"),
    id: z.string(),
    status: z.number().int(),
    headers: z.record(z.string(), z.string()),
    body: z.string(),
  }),
  z.object({
    type: z.literal("githubai.platform.result"),
    id: z.string(),
    ok: z.boolean(),
    error: z.string().optional(),
  }),
  z.object({ type: z.literal("githubai.event"), event: z.enum(["refresh", "session-changed"]) }),
]);

// ---------------------------------------------------------------------------------------------------------
// Inferred types
// ---------------------------------------------------------------------------------------------------------

export type BridgeRequest = z.infer<typeof BridgeRequestSchema>;
export type BridgePlatformRequest = z.infer<typeof BridgePlatformRequestSchema>;
export type BridgeInbound = z.infer<typeof BridgeInboundSchema>;
export type BridgeOutbound = z.infer<typeof BridgeOutboundSchema>;
