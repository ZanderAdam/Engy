// The server binds to only one interface. If ENGY_BIND_HOST names a specific
// non-loopback address, the server does not listen on localhost. The daemon
// must then connect to the bind address.
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '::1', '0.0.0.0', '::'];

/** Host the local daemon must use to reach a server with this bind host. */
function daemonHost(bindHost) {
  const host = bindHost?.trim() || '127.0.0.1';
  return LOCAL_HOSTS.includes(host) ? 'localhost' : host;
}

module.exports = { daemonHost };
