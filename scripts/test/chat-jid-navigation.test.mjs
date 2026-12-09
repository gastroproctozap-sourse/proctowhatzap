import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as jidPathModule from "../../src/lib/chat-jid-path.ts";
const { chatJidFromPathname, chatJidToPath, parseChatJidSegment } = jidPathModule.default ?? jidPathModule;

const contact = "5511999990000@s.whatsapp.net";
const group = "120363012345678901@g.us";
const oldGroup = "5511999990000-1600000000@g.us";
const lid = "123456789012345@lid";

test("contact keeps legacy numeric URL and round-trips", () => {
  assert.equal(chatJidToPath(contact), "/dashboard/chat/5511999990000");
  assert.equal(chatJidFromPathname("/dashboard/chat/5511999990000"), contact);
});

test("legacy numeric links still work (leading zero, formatting, c.us)", () => {
  assert.equal(chatJidFromPathname("/dashboard/chat/0812345678"), "62812345678@s.whatsapp.net");
  assert.equal(parseChatJidSegment("%2B55%2011%2099999-0000"), "5511999990000@s.whatsapp.net");
  assert.equal(parseChatJidSegment("5511999990000@c.us"), contact);
});

test("groups and LIDs keep full identity and never become contacts", () => {
  for (const jid of [group, oldGroup, lid]) {
    const path = chatJidToPath(jid);
    assert.ok(path.includes("%40"), path);
    assert.equal(chatJidFromPathname(path), jid);
    assert.equal(chatJidFromPathname(path.replace("%40", "@")), jid);
  }
  assert.notEqual(chatJidFromPathname(chatJidToPath(group)), "120363012345678901@s.whatsapp.net");
});

test("invalid segments are rejected", () => {
  for (const bad of ["abc", "", "123@evil.com", "12a@g.us", "@g.us", "1@@g.us", "1@g.us@lid", "%E0%A4%A", "12/../34", "1-2@s.whatsapp.net", "1@broadcast"]) {
    assert.equal(parseChatJidSegment(bad), null, bad);
  }
  assert.equal(chatJidToPath("junk"), "/dashboard/chat");
  assert.equal(chatJidFromPathname("/dashboard/chat/12/34"), null);
  assert.equal(chatJidFromPathname("/dashboard/other/123"), null);
});

test("popstate-style navigation resolves each path independently", () => {
  const seq = ["/dashboard/chat", chatJidToPath(group), chatJidToPath(contact), chatJidToPath(lid), "/dashboard/chat/zzz"];
  assert.deepEqual(seq.map(chatJidFromPathname), [null, group, contact, lid, null]);
});

test("layout and [jid] page use the shared helpers", () => {
  const layout = readFileSync("src/components/chat/chat-layout-client.tsx", "utf8");
  const page = readFileSync("src/app/dashboard/chat/[jid]/page.tsx", "utf8");
  assert.match(layout, /chatJidFromPathname\(window\.location\.pathname\)/);
  assert.match(layout, /chatJidToPath\(selectedChat\.jid\)/);
  assert.doesNotMatch(layout, /@s\.whatsapp\.net/);
  assert.match(page, /parseChatJidSegment\(rawJid\)/);
  assert.doesNotMatch(page, /replace\(\/\\D\/g/);
});