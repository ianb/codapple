// The menu of models an agent can run on, shared by the drawing page and the studio page.

import type { JSX } from "preact";
import type { AgentStatus } from "../shared/protocol.js";

/** The model the agent runs on: a menu of the engine's models, the choice kept per drawing. */
export function ModelMenu({ agent, choose }: { agent: AgentStatus; choose: (model: string) => void }): JSX.Element | null {
  if (agent.models === undefined || agent.models.length === 0) return null;
  return (
    <select class="model-menu" title="The model the agent runs on, from its next turn" value={agent.model ?? ""} onChange={(e) => choose(e.currentTarget.value)}>
      {agent.models.map((x) => (
        <option key={x.id} value={x.id}>
          {x.label}
        </option>
      ))}
    </select>
  );
}
