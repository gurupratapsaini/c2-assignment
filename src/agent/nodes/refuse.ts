import { REFUSAL } from "../constants.js";
import type { AgentStateType } from "../state.js";
import { traced } from "./common.js";

/** The refusal is a constant from code: whatever the model said is discarded. */
export const refuseNode = () => (_state: AgentStateType) =>
  traced("refuse", async () => ({
    update: { result: { status: "refused" as const, answer: REFUSAL, citations: [] } },
  }));
