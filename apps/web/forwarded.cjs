// SPDX-License-Identifier: AGPL-3.0-or-later
// Preloaded into the web server (`node --require ./forwarded.cjs`). Next.js keeps a
// client-sent X-Forwarded-For and adds the connecting address only when the header is
// missing, so a client could name any address and the API, which trusts this container,
// would record it. Appending the connecting address to every request, as a proxy should,
// lets the API's SWAR_TRUST_PROXY pick the nearest untrusted hop: the real client.
"use strict";
const http = require("node:http");

function appendPeer(req) {
  const peer = req.socket && req.socket.remoteAddress;
  if (!peer) return;
  const prior = req.headers["x-forwarded-for"];
  const list = Array.isArray(prior) ? prior.join(", ") : prior;
  req.headers["x-forwarded-for"] = list ? `${list}, ${peer}` : peer;
}

const emit = http.Server.prototype.emit;
http.Server.prototype.emit = function (event, req, ...rest) {
  if (event === "request" && req && req.headers) appendPeer(req);
  return emit.call(this, event, req, ...rest);
};

module.exports = { appendPeer };
