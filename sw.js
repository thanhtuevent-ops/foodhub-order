const CACHE_NAME = 'foodhub-v1';
const ASSETS = [
    '/',
    '/index.html',
    '/index.css',
    '/app.js',
    '/manifest.json',
    '/images/burger.png',
    '/images/wings.png',
    '/images/banh_mi.png',
    '/images/pizza.png',
    '/images/boba_tea.png',
    '/images/pho.png'
];

// Install — cache app shell
self.addEventListener('install', (e) => {
    e.waitUntil(
        caches.open(CACHE_NAME)
            .then(cache => cache.addAll(ASSETS))
            .then(() => self.skipWaiting())
    );
});

// Activate — clean old caches
self.addEventListener('activate', (e) => {
    e.waitUntil(
        caches.keys().then(keys =>
            Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k)))
        ).then(() => self.clients.claim())
    );
});

// Fetch — network first, fallback to cache
self.addEventListener('fetch', (e) => {
    // Skip non-GET and API/Supabase requests
    if (e.request.method !== 'GET') return;
    const url = new URL(e.request.url);
    if (url.hostname.includes('supabase') || url.hostname.includes('telegram')) return;

    e.respondWith(
        fetch(e.request)
            .then(res => {
                // Cache successful responses
                if (res.ok) {
                    const clone = res.clone();
                    caches.open(CACHE_NAME).then(cache => cache.put(e.request, clone));
                }
                return res;
            })
            .catch(() => caches.match(e.request))
    );
});
