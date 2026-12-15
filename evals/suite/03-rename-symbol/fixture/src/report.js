import { getUser } from "./users.js";

export function report(ids) {
  return ids.map((id) => getUser(id)).join(", ");
}
