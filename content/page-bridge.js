(() => {
  'use strict';

  if (window.__PPD_BRIDGE_LOADED__) return;
  window.__PPD_BRIDGE_LOADED__ = true;

  const networkState = {
    shareResolve: null,
    shareDetail: null,
    driveList: null
  };

  function parseUrl(rawUrl) {
    try {
      return new URL(String(rawUrl || ''), location.href);
    } catch {
      return null;
    }
  }

  function normalizedPath(url) {
    const path = url.pathname.replace(/\/+$/, '');
    return path || '/';
  }

  function recordRequest(rawUrl, method = 'GET') {
    try {
      const url = parseUrl(rawUrl);
      if (!url) return;
      const path = normalizedPath(url);
      if (!path.startsWith('/drive/v1/')) return;
      const upperMethod = String(method || 'GET').toUpperCase();

      if (upperMethod === 'GET' && path === '/drive/v1/share') {
        const shareId = url.searchParams.get('share_id') || '';
        if (shareId) {
          networkState.shareResolve = {
            ...(networkState.shareResolve || {}),
            shareId,
            passCode: url.searchParams.get('pass_code') || '',
            at: Date.now()
          };
        }
      } else if (upperMethod === 'GET' && path === '/drive/v1/share/detail') {
        const shareId = url.searchParams.get('share_id') || '';
        networkState.shareDetail = {
          shareId,
          parentId: url.searchParams.get('parent_id') || null,
          passCodeToken: url.searchParams.get('pass_code_token') || '',
          at: Date.now()
        };
      } else if (upperMethod === 'GET' && path === '/drive/v1/files') {
        networkState.driveList = {
          parentId: url.searchParams.get('parent_id') || null,
          at: Date.now()
        };
      }
    } catch {
      // Never interfere with the page's own network handling.
    }
  }

  function recordShareResponse(rawUrl, data) {
    try {
      if (!data || typeof data !== 'object') return;
      const url = parseUrl(rawUrl);
      if (!url) return;
      const path = normalizedPath(url);

      if (path === '/drive/v1/share') {
        const shareId = url.searchParams.get('share_id') || networkState.shareResolve?.shareId || '';
        networkState.shareResolve = {
          shareId,
          passCode: url.searchParams.get('pass_code') || networkState.shareResolve?.passCode || '',
          passCodeToken: typeof data.pass_code_token === 'string' ? data.pass_code_token : '',
          shareStatus: typeof data.share_status === 'string' ? data.share_status : '',
          title: typeof data.title === 'string' ? data.title : '',
          at: Date.now()
        };
      } else if (path === '/drive/v1/share/detail') {
        const shareId = url.searchParams.get('share_id') || networkState.shareDetail?.shareId || '';
        networkState.shareDetail = {
          shareId,
          parentId: url.searchParams.get('parent_id') || null,
          passCodeToken: url.searchParams.get('pass_code_token') || networkState.shareDetail?.passCodeToken || '',
          at: Date.now()
        };
      }
    } catch {
      // Ignore malformed responses.
    }
  }

  function patchNetwork() {
    if (typeof window.fetch === 'function') {
      const originalFetch = window.fetch;
      window.fetch = function patchedFetch(input, init) {
        let requestUrl = '';
        let method = 'GET';
        try {
          if (typeof input === 'string') requestUrl = input;
          else if (input instanceof Request) requestUrl = input.url;
          else requestUrl = String(input || '');
          method = (init?.method || (input instanceof Request ? input.method : 'GET') || 'GET').toUpperCase();
          recordRequest(requestUrl, method);
        } catch {
          // Ignore recording errors and call the original fetch.
        }

        const result = originalFetch.apply(this, arguments);
        try {
          const url = parseUrl(requestUrl);
          const path = url ? normalizedPath(url) : '';
          if (path === '/drive/v1/share' || path === '/drive/v1/share/detail') {
            result
              .then((response) => {
                try {
                  response.clone().json().then((data) => recordShareResponse(requestUrl, data)).catch(() => {});
                } catch {
                  // Ignore clone/parse errors.
                }
              })
              .catch(() => {});
          }
        } catch {
          // Ignore recording errors.
        }
        return result;
      };
    }

    if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest.prototype) {
      const originalOpen = XMLHttpRequest.prototype.open;
      const originalSend = XMLHttpRequest.prototype.send;

      XMLHttpRequest.prototype.open = function patchedOpen(method, url) {
        try {
          this.__ppdRequest = {
            method: String(method || 'GET').toUpperCase(),
            url: String(url || '')
          };
          recordRequest(this.__ppdRequest.url, this.__ppdRequest.method);
        } catch {
          // Ignore recording errors.
        }
        return originalOpen.apply(this, arguments);
      };

      XMLHttpRequest.prototype.send = function patchedSend() {
        try {
          const meta = this.__ppdRequest;
          if (meta) {
            const url = parseUrl(meta.url);
            const path = url ? normalizedPath(url) : '';
            if (path === '/drive/v1/share' || path === '/drive/v1/share/detail') {
              this.addEventListener('load', () => {
                try {
                  if (this.responseType === '' || this.responseType === 'text') {
                    const text = this.responseText;
                    if (text) recordShareResponse(meta.url, JSON.parse(text));
                  } else if (this.responseType === 'json') {
                    recordShareResponse(meta.url, this.response);
                  }
                } catch {
                  // Ignore parse errors.
                }
              }, { once: true });
            }
          }
        } catch {
          // Ignore recording errors.
        }
        return originalSend.apply(this, arguments);
      };
    }
  }

  function safeRoute(route) {
    if (!route) return null;
    const params = {};
    try {
      for (const [key, value] of Object.entries(route.params || {})) {
        if (typeof value === 'string' || typeof value === 'number') params[key] = String(value);
        else if (Array.isArray(value)) params[key] = value.filter((item) => typeof item === 'string' || typeof item === 'number').map(String);
      }
    } catch {
      // Ignore malformed route params.
    }
    return {
      name: String(route.name || ''),
      path: String(route.path || location.pathname),
      params
    };
  }

  function readRouterRoute() {
    try {
      const app = document.querySelector('#app')?.__vue_app__;
      const router = app?.config?.globalProperties?.$router;
      const route = safeRoute(router?.currentRoute?.value);
      if (route) return route;
    } catch {
      // Try the Nuxt app next.
    }
    try {
      const nuxt = typeof window.useNuxtApp === 'function' ? window.useNuxtApp() : null;
      const route = safeRoute(nuxt?.$router?.currentRoute?.value);
      if (route) return route;
    } catch {
      // No Vue router available.
    }
    return null;
  }

  function getSharePiniaState() {
    try {
      const nuxt = typeof window.useNuxtApp === 'function' ? window.useNuxtApp() : null;
      const share = nuxt?.$pinia?.state?.value?.share;
      if (!share || typeof share !== 'object') return null;

      const data = share.data && typeof share.data === 'object' ? share.data : {};
      const curDirFiles = share.curDirFiles;
      const files = Array.isArray(curDirFiles)
        ? curDirFiles
        : (Array.isArray(curDirFiles?.files) ? curDirFiles.files : []);
      const detail = share.detail && typeof share.detail === 'object' ? share.detail : {};
      const detailKeys = Object.keys(detail);
      const dirs = Array.isArray(share.dirs) ? share.dirs : [];

      let parentId = null;
      if (files[0]?.parent_id) {
        parentId = String(files[0].parent_id);
      } else if (dirs.length && detail[dirs[dirs.length - 1]]) {
        parentId = String(dirs[dirs.length - 1]);
      } else if (detailKeys.length) {
        parentId = String(detailKeys[detailKeys.length - 1]);
      }

      return {
        parentId,
        passCodeToken: typeof data.pass_code_token === 'string' ? data.pass_code_token : '',
        shareStatus: typeof data.share_status === 'string' ? data.share_status : '',
        title: typeof data.title === 'string' ? data.title : ''
      };
    } catch {
      return null;
    }
  }

  function getContext() {
    const url = new URL(location.href);
    const parts = url.pathname.split('/').filter(Boolean);
    const route = readRouterRoute();
    const routeName = String(route?.name || '').toLowerCase();

    const baseContext = {
      url: location.href,
      origin: location.origin,
      pathname: url.pathname,
      routeName,
      pageType: 'other',
      mode: 'unsupported',
      shareId: '',
      parentId: null,
      passCodeToken: '',
      shareStatus: '',
      title: ''
    };

    if (parts[0] === 's' && parts[1]) {
      const shareId = String(route?.params?.share_id || route?.params?.shareId || parts[1]);
      const pinia = getSharePiniaState();
      const netDetail = networkState.shareDetail && networkState.shareDetail.shareId === shareId
        ? networkState.shareDetail
        : null;
      const netResolve = networkState.shareResolve && networkState.shareResolve.shareId === shareId
        ? networkState.shareResolve
        : null;
      const recentNetDetail = netDetail && Date.now() - netDetail.at < 3000 ? netDetail : null;

      let parentId = recentNetDetail ? recentNetDetail.parentId : (pinia ? pinia.parentId : (netDetail ? netDetail.parentId : null));
      if (parentId === undefined) parentId = null;

      return {
        ...baseContext,
        pageType: 'share',
        mode: 'share',
        shareId,
        parentId: parentId ? String(parentId) : null,
        passCodeToken: pinia?.passCodeToken || netDetail?.passCodeToken || netResolve?.passCodeToken || '',
        shareStatus: pinia?.shareStatus || netResolve?.shareStatus || '',
        title: pinia?.title || netResolve?.title || ''
      };
    }

    const driveParts = parts[0] === 'drive' ? parts.slice(1) : parts;
    const section = String(driveParts[0] || routeName || '').toLowerCase();

    if (section === 'all' || routeName === 'all') {
      const rawSegment = driveParts[0] === 'all' ? driveParts[1] : '';
      let parentId = null;
      if (rawSegment && !['files', 'folders'].includes(rawSegment)) {
        try {
          parentId = decodeURIComponent(rawSegment);
        } catch {
          parentId = rawSegment;
        }
      }
      if (!parentId && routeName === 'all' && route?.params?.id && !['files', 'folders'].includes(String(route.params.id))) {
        parentId = String(route.params.id);
      }
      return {
        ...baseContext,
        pageType: 'drive',
        mode: 'drive-all',
        parentId: parentId || null
      };
    }

    if (section === 'recent' || routeName === 'recent') {
      return {
        ...baseContext,
        pageType: 'drive',
        mode: 'drive-recent',
        parentId: null
      };
    }

    return baseContext;
  }

  patchNetwork();

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const message = event.data;
    if (!message || message.source !== 'ppd-content' || message.type !== 'PPD_GET_CONTEXT') return;
    let context;
    try {
      context = getContext();
    } catch {
      context = { pageType: 'other', mode: 'unsupported' };
    }
    window.postMessage({
      source: 'ppd-bridge',
      type: 'PPD_CONTEXT',
      requestId: message.requestId,
      context
    }, '*');
  });

  try {
    Object.defineProperty(window, '__PPD_BRIDGE__', {
      value: { getContext },
      configurable: true,
      enumerable: false
    });
  } catch {
    // Debug helper is optional.
  }
})();

