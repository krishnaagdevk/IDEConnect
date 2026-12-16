const editsByChat = new Map<string, Set<string>>();

export function resetUnverifiedEditsForTests(): void {
  editsByChat.clear();
}

export function recordChatEdit(chatId: string, filePath?: string): void {
  const key = chatId || "default";
  let files = editsByChat.get(key);
  if (!files) {
    files = new Set<string>();
    editsByChat.set(key, files);
  }
  files.add(filePath || "<edit>");
}

export function clearChatEdits(chatId: string): void {
  editsByChat.delete(chatId || "default");
}

export function getUnverifiedEditCount(chatId: string): number {
  return editsByChat.get(chatId || "default")?.size ?? 0;
}

export function formatUnverifiedReminder(chatId: string): string | undefined {
  const count = getUnverifiedEditCount(chatId);
  if (count === 0) {
    return undefined;
  }
  return `${count} file${count === 1 ? "" : "s"} changed since checks last passed. Run run_checks before saying you are done.`;
}
