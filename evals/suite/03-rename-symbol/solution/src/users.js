const users = { 1: "Asha", 2: "Ben" };

export function fetchUser(id) {
  return users[id] ?? "unknown";
}
