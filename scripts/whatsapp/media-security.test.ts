import { test } from "node:test";
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { canDeleteSession } from "../../src/lib/session-deletion";
import {
    parseMediaFilename,
    parseMediaUrl,
    resolveMediaByFilename,
    resolveMediaByMessage,
    resolvePrivateMediaFile,
    type MediaFileSystem,
    type MediaMessage,
    type MediaReadDependencies,
    type MediaSession,
} from "../../src/lib/media-security";

const filename = "demo-ai-fixture-message001.png";
const session: MediaSession = {
    id: "db-session-fixture",
    sessionId: "demo-ai-fixture",
    userId: "owner-fixture",
};
const message: MediaMessage = {
    id: "message-row-fixture",
    sessionId: session.id,
    keyId: "message001",
    mediaUrl: `/api/media/${filename}`,
    type: "IMAGE",
    remoteJid: "15551234567@s.whatsapp.net",
};

async function fixture(t: { after: (fn: () => Promise<void>) => void }, includeFile = true) {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "waakg-media-security-"));
    t.after(async () => fs.rm(root, { recursive: true, force: true }));
    if (includeFile) await fs.writeFile(path.join(root, filename), Buffer.from("synthetic fixture"));

    const calls = { sessions: 0, access: 0, messages: 0 };
    const dependencies: MediaReadDependencies = {
        findSessionByExternalId: async id => {
            calls.sessions++;
            return id === session.sessionId ? session : null;
        },
        findSessionByIdentifier: async id => {
            calls.sessions++;
            return id === session.id || id === session.sessionId ? session : null;
        },
        canAccessSession: async userId => {
            calls.access++;
            return userId === session.userId || userId === "shared-fixture";
        },
        findMessageBySessionAndKey: async (sessionId, keyId) => {
            calls.messages++;
            return sessionId === message.sessionId && keyId === message.keyId ? message : null;
        },
        findMessageById: async id => {
            calls.messages++;
            return id === message.id ? message : null;
        },
        authorizeMessage: async user => user.id === session.userId || user.id === "shared-fixture" || user.role === "SUPERADMIN",
        mediaRoot: root,
    };

    return { root, dependencies, calls };
}

test("safe media authorization and private file resolution", async t => {
    await t.test("owner can read a media file linked to their session", async t => {
        const f = await fixture(t);
        const result = await resolveMediaByFilename({ id: session.userId, role: "OWNER" }, filename, f.dependencies);
        assert.equal(result.kind, "ok");
        if (result.kind === "ok") {
            assert.equal(result.file.path, await fs.realpath(path.join(f.root, filename)));
        }
    });

    await t.test("SUPERADMIN can read an authorized media file", async t => {
        const f = await fixture(t);
        f.dependencies.canAccessSession = async (_id, role) => role === "SUPERADMIN";
        const result = await resolveMediaByFilename({ id: "admin-fixture", role: "SUPERADMIN" }, filename, f.dependencies);
        assert.equal(result.kind, "ok");
    });

    await t.test("shared session access permits reading only the linked media", async t => {
        const f = await fixture(t);
        const result = await resolveMediaByFilename({ id: "shared-fixture", role: "STAFF" }, filename, f.dependencies);
        assert.equal(result.kind, "ok");
    });

    await t.test("shared session access alone does not permit reading unassigned media", async t => {
        const f = await fixture(t);
        f.dependencies.authorizeMessage = async user => user.id === session.userId;
        const result = await resolveMediaByFilename({ id: "shared-fixture", role: "STAFF" }, filename, f.dependencies);
        assert.equal(result.kind, "forbidden");
    });

    await t.test("shared access does not permit deleting media", () => {
        assert.equal(canDeleteSession("shared-fixture", "STAFF", session.userId), false);
    });

    await t.test("owner and SUPERADMIN retain the approved deletion permission", () => {
        assert.equal(canDeleteSession(session.userId, "OWNER", session.userId), true);
        assert.equal(canDeleteSession("admin-fixture", "SUPERADMIN", session.userId), true);
    });

    await t.test("user without session access is denied before message lookup", async t => {
        const f = await fixture(t);
        const result = await resolveMediaByFilename({ id: "unrelated-fixture", role: "STAFF" }, filename, f.dependencies);
        assert.equal(result.kind, "forbidden");
        assert.equal(f.calls.messages, 0);
    });

    await t.test("missing media files return not found", async t => {
        const f = await fixture(t, false);
        const result = await resolveMediaByFilename({ id: session.userId, role: "OWNER" }, filename, f.dependencies);
        assert.equal(result.kind, "not-found");
    });

    await t.test("invalid references are rejected", () => {
        assert.equal(parseMediaUrl("https://example.invalid/media.png"), null);
        assert.equal(parseMediaUrl(`/api/media/${filename}?download=1`), null);
        assert.equal(parseMediaUrl(null), null);
    });

    await t.test("traversal attempts are rejected", () => {
        assert.equal(parseMediaFilename("../secret.png"), null);
        assert.equal(parseMediaFilename("session-..-secret.png"), null);
        assert.equal(parseMediaFilename("%2e%2e%2fsecret.png"), null);
    });

    await t.test("absolute paths are rejected", () => {
        assert.equal(parseMediaFilename("C:\\private\\secret.png"), null);
        assert.equal(parseMediaFilename("/private/secret.png"), null);
    });

    await t.test("symlinks are rejected without following their targets", async () => {
        const root = path.resolve(os.tmpdir(), "synthetic-private-media");
        const outside = path.resolve(os.tmpdir(), "synthetic-outside.png");
        let candidateWasResolved = false;
        const fileSystem: MediaFileSystem = {
            realpath: async filePath => {
                if (filePath === root) return root;
                candidateWasResolved = true;
                return outside;
            },
            lstat: async () => ({
                isFile: () => false,
                isSymbolicLink: () => true,
            }),
            stat: async () => {
                throw new Error("stat must not follow a symlink");
            },
        };
        const result = await resolvePrivateMediaFile(filename, root, fileSystem);
        assert.equal(result.kind, "invalid");
        assert.equal(candidateWasResolved, false);
    });

    await t.test("canonical paths outside the media root are rejected", async () => {
        const root = path.resolve(os.tmpdir(), "synthetic-private-media");
        const outside = path.resolve(os.tmpdir(), "synthetic-outside.png");
        const fileSystem: MediaFileSystem = {
            realpath: async filePath => filePath === root ? root : outside,
            lstat: async () => ({
                isFile: () => true,
                isSymbolicLink: () => false,
            }),
            stat: async () => {
                throw new Error("stat must not inspect an outside path");
            },
        };
        const result = await resolvePrivateMediaFile(filename, root, fileSystem);
        assert.equal(result.kind, "invalid");
    });

    await t.test("unassociated files and messages from another session are denied", async t => {
        const f = await fixture(t);
        f.dependencies.findSessionByExternalId = async () => null;
        assert.equal((await resolveMediaByFilename({ id: session.userId, role: "OWNER" }, filename, f.dependencies)).kind, "not-found");

        f.dependencies.findSessionByExternalId = async () => session;
        f.dependencies.findMessageBySessionAndKey = async () => ({ ...message, sessionId: "another-session" });
        assert.equal((await resolveMediaByFilename({ id: session.userId, role: "OWNER" }, filename, f.dependencies)).kind, "not-found");
    });

    await t.test("message download checks canonical session and media association", async t => {
        const f = await fixture(t);
        const result = await resolveMediaByMessage(
            { id: session.userId, role: "OWNER" },
            session.id,
            message.id,
            f.dependencies
        );
        assert.equal(result.kind, "ok");

        f.dependencies.findMessageById = async () => ({ ...message, sessionId: "another-session" });
        assert.equal((await resolveMediaByMessage(
            { id: session.userId, role: "OWNER" },
            session.id,
            message.id,
            f.dependencies
        )).kind, "forbidden");
    });

    await t.test("authentication failure performs no lookups or filesystem checks", async t => {
        const f = await fixture(t);
        assert.equal((await resolveMediaByFilename(null, filename, f.dependencies)).kind, "unauthorized");
        assert.deepEqual(f.calls, { sessions: 0, access: 0, messages: 0 });
    });

    await t.test("simulated checks use read-only dependencies and leave fixture contents unchanged", async t => {
        const f = await fixture(t);
        const before = await fs.readFile(path.join(f.root, filename));
        await resolveMediaByFilename({ id: session.userId, role: "OWNER" }, filename, f.dependencies);
        const after = await fs.readFile(path.join(f.root, filename));
        assert.deepEqual(after, before);
        assert.deepEqual(await fs.readdir(f.root), [filename]);
    });
});
