import { fetchUser } from "./users.js";

export function report(ids) {
  return ids.map((id) => fetchUser(id)).join(", ");
}
