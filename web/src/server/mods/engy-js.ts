import { MIME_TYPES } from './mime';

const CLIENT = String.raw`
  var TIMEOUT_MS = 30000;
  var FILE_TIMEOUT_MS = 120000;
  var NOT_IN_ENGY = 'This page is not open in Engy. Open the mod from its tab in an Engy project.';
  var inFrame = window.parent !== window;
  var pending = {};
  var targetListeners = [];
  var prefix = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  var nextId = 0;

  window.addEventListener('message', function (event) {
    if (event.source !== window.parent || event.origin !== ENGY_ORIGIN) return;
    var message = event.data;
    if (!message || message.engy !== 1) return;
    if (message.event === 'target') {
      targetListeners.forEach(function (listener) {
        listener(message.data);
      });
      return;
    }
    var call = pending[message.id];
    if (!call) return;
    delete pending[message.id];
    clearTimeout(call.timer);
    if (message.ok) call.resolve(message.result);
    else call.reject(new Error(String((message.error && message.error.message) || message.error)));
  });

  function request(method, params) {
    if (!inFrame) return Promise.reject(new Error(NOT_IN_ENGY));
    var id = prefix + '-' + ++nextId;
    var timeout = method.indexOf('files.') === 0 ? FILE_TIMEOUT_MS : TIMEOUT_MS;
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        delete pending[id];
        reject(new Error('Engy did not answer ' + method + ' in ' + timeout / 1000 + ' s. Reload the mod.'));
      }, timeout);
      pending[id] = { resolve: resolve, reject: reject, timer: timer };
      window.parent.postMessage({ engy: 1, id: id, method: method, params: params || {} }, ENGY_ORIGIN);
    });
  }

  function toBytes(base64) {
    var binary = atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function toBase64(bytes) {
    var binary = '';
    for (var i = 0; i < bytes.length; i += 32768) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
    }
    return btoa(binary);
  }

  function mimeTypeOf(path) {
    var extension = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
    return MIME_TYPES[extension] || 'application/octet-stream';
  }

  function decode(base64, path, as) {
    var bytes = toBytes(base64);
    if (as === 'blob') return new Blob([bytes], { type: mimeTypeOf(path) });
    var text = new TextDecoder().decode(bytes);
    if (as !== 'json') return text;
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new Error(path + ' is not valid JSON: ' + error.message);
    }
  }

  function bytesOf(content) {
    if (typeof content === 'string') return Promise.resolve(new TextEncoder().encode(content));
    if (content instanceof Blob) {
      return content.arrayBuffer().then(function (buffer) {
        return new Uint8Array(buffer);
      });
    }
    if (content instanceof ArrayBuffer) return Promise.resolve(new Uint8Array(content));
    return Promise.reject(
      new Error('files.write takes a string, a Blob or an ArrayBuffer. Use JSON.stringify for objects.'),
    );
  }

  window.engy = {
    context: function () {
      return request('context');
    },
    terminal: {
      target: function () {
        return request('terminal.target');
      },
      send: function (text, options) {
        return request('terminal.send', { text: text, submit: Boolean(options && options.submit) });
      },
    },
    files: {
      list: function (path) {
        return request('files.list', { path: path || '.' }).then(function (result) {
          return Array.isArray(result) ? result : result.entries;
        });
      },
      read: function (path, options) {
        var as = (options && options.as) || 'text';
        if (as !== 'text' && as !== 'json' && as !== 'blob') {
          return Promise.reject(new Error('files.read: "as" must be text, json or blob.'));
        }
        return request('files.read', { path: path }).then(function (result) {
          return decode(result.base64, path, as);
        });
      },
      write: function (path, content) {
        return bytesOf(content)
          .then(function (bytes) {
            return request('files.write', { path: path, base64: toBase64(bytes) });
          })
          .then(function () {});
      },
    },
    tasks: {
      create: function (task) {
        return request('tasks.create', {
          title: task && task.title,
          description: task && task.description,
        }).then(function (result) {
          return result && typeof result === 'object' ? result.id : result;
        });
      },
    },
    onTarget: function (listener) {
      targetListeners.push(listener);
      return function () {
        targetListeners = targetListeners.filter(function (other) {
          return other !== listener;
        });
      };
    },
  };
`;

export function buildEngyJs(engyOrigin: string): string {
  return [
    '(function () {',
    `  var ENGY_ORIGIN = ${JSON.stringify(engyOrigin)};`,
    `  var MIME_TYPES = ${JSON.stringify(MIME_TYPES)};`,
    CLIENT,
    '})();',
  ].join('\n');
}
