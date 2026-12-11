import { invokeJson } from "../json.js";
import { ROUTE_FALLBACK, RouteSchema, routePrompt } from "../prompts.js";
import type { AgentStateType } from "../state.js";
import { traced, type NodeDeps } from "./common.js";

export const routeNode = (deps: NodeDeps) => (state: AgentStateType) =>
  traced("route", async () => {
    const { value } = await invokeJson(
      deps.llms.grader,
      routePrompt(state.question),
      RouteSchema,
      ROUTE_FALLBACK,
      { label: "route", logger: deps.logger },
    );
    return { update: { routeDecision: value.route }, info: { route: value.route } };
  });
