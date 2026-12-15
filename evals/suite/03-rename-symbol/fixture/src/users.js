const users = { 1: "Asha", 2: "Ben" };

export function getUser(id) {
  return users[id] ?? "unknown";
}
