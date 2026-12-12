'use strict';

self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

// Keep network requests pass-through so real-time rooms and range audio streams work directly
self.addEventListener('fetch', () => {});
