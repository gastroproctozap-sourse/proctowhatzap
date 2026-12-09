import http from "node:http";
import net from "node:net";
import { createRequire, syncBuiltinESMExports } from "node:module";

const connect = net.connect;
const createConnection = net.createConnection;
const request = http.request;
const get = http.get;

await import("./block-network.mjs");

globalThis.WebSocket = createRequire(import.meta.url)("ws");
globalThis.MozWebSocket = undefined;
const allowedPorts = new Set();
globalThis.__waAkgAllowLoopbackPort = port => allowedPorts.add(port);

function endpoint(args, protocol = "tcp") {
  const first = args[0];
  if (typeof first === "string" || first instanceof URL) {
    const url = new URL(first);
    return { host: url.hostname, port: Number(url.port) || (url.protocol === "https:" ? 443 : 80) };
  }
  if (first && typeof first === "object") {
    return {
      host: first.host || first.hostname,
      port: Number(first.port) || (protocol === "http" ? 80 : 0),
    };
  }
  return {
    host: typeof args[1] === "string" ? args[1] : undefined,
    port: Number(first),
  };
}

function assertLoopbackEndpoint(args, protocol) {
  const { host, port } = endpoint(args, protocol);
  if (host !== "127.0.0.1" || !allowedPorts.has(port)) {
    throw new Error("NETWORK_DISABLED_OUTSIDE_SOCKET_TEST_SERVER");
  }
}

function allowLoopback(nativeConnect) {
  return function (...args) {
    assertLoopbackEndpoint(args, "tcp");
    return nativeConnect.apply(net, args);
  };
}

net.connect = allowLoopback(connect);
net.createConnection = allowLoopback(createConnection);
http.request = function (...args) {
  assertLoopbackEndpoint(args, "http");
  return request.apply(http, args);
};
http.get = function (...args) {
  assertLoopbackEndpoint(args, "http");
  return get.apply(http, args);
};
syncBuiltinESMExports();
