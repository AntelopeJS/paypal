import { TextAt } from "./json";
import { NotFound } from "./problems";
import type { Reply } from "./server";
import type { SimState } from "./state";

const OK = 200;

export function GetEvent(state: SimState, id: string): Reply {
  const event = state.events.find(({ body }) => TextAt(body, "id") === id);
  if (!event) throw NotFound();
  return { status: OK, body: () => event.body };
}
