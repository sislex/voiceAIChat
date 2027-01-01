import { expectTypeOf, it } from "vitest"
import type { MediaErrorCode } from "@sislexa/agent-contracts"
import type { RemoteMediaErrorCode } from "./remoteMedia"

// The pinned 1.7.0 contract predates these codes, both present in agent 0.35.8.
type AgentMediaErrorCode = MediaErrorCode | "camera_busy" | "camera_unchanged_frames"

it("keeps Core error codes aligned with the agent contract", () => {
  expectTypeOf<RemoteMediaErrorCode>().toEqualTypeOf<AgentMediaErrorCode>()
})
