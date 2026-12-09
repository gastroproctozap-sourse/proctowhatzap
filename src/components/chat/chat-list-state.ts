export type ChatListStatus = "loading" | "success" | "error";
export type ChatListView = "loading" | "error" | "empty" | "list" | "list-error";

export type ChatListReadResult<T> =
    | { kind: "success"; value: T }
    | { kind: "error"; error: unknown }
    | { kind: "stale" };

export function getChatListView(status: ChatListStatus, chatCount: number): ChatListView {
    if (status === "loading" && chatCount === 0) return "loading";
    if (status === "error") return chatCount === 0 ? "error" : "list-error";
    return chatCount === 0 ? "empty" : "list";
}

export async function performChatListRead<T>(
    read: () => Promise<T>,
    isCurrent: () => boolean
): Promise<ChatListReadResult<T>> {
    try {
        const value = await read();
        return isCurrent() ? { kind: "success", value } : { kind: "stale" };
    } catch (error) {
        return isCurrent() ? { kind: "error", error } : { kind: "stale" };
    }
}
