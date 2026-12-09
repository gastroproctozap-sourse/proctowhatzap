import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import { syncBuiltinESMExports } from "node:module";

const blockNetwork = () => {
  throw new Error("NETWORK_DISABLED_IN_SAFE_TESTS");
};

globalThis.fetch = blockNetwork;
http.request = blockNetwork;
http.get = blockNetwork;
https.request = blockNetwork;
https.get = blockNetwork;
net.connect = blockNetwork;
net.createConnection = blockNetwork;
tls.connect = blockNetwork;
syncBuiltinESMExports();
