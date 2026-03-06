/* ===================================================================
   FoodHub — app.js
   Supabase-powered: products, cart, OTP, orders, live status
   =================================================================== */

// ===== SUPABASE CONFIG =====
const SUPABASE_URL = 'https://ocjudezjrifbefquhbyd.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9janVkZXpqcmlmYmVmcXVoYnlkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI3OTA3MjcsImV4cCI6MjA4ODM2NjcyN30.1EvrYdOvcOpnJxqH2-oL3p-ix6VPXtsLFjhSpDEUj54';

let sb; // Supabase client — initialized in init()

// ===== STATE =====
const state = {
    storeOpen: true,
    products: [],
    cart: {},          // { productId: qty }
    currentStep: 1,
    otpSent: false,
    otpVerified: false,
    otpCode: '',
    otpTimer: null,
    customer: {},
    lastOrderCode: null,
    statusPollTimer: null
};

// ===== FORMATTERS =====
function formatVND(amount) {
    return amount.toLocaleString('vi-VN') + '₫';
}

// ===== DATA LAYER (Supabase) =====
async function loadProducts() {
    const { data, error } = await sb.from('products').select('*').order('id');
    if (error) { console.error('Load products error:', error); return; }
    state.products = data;
}

async function loadStoreStatus() {
    const { data } = await sb.from('settings').select('value').eq('key', 'store_open').single();
    if (data) state.storeOpen = data.value === 'true';
}

async function updateProductStock(productId, newStock) {
    await sb.from('products').update({ stock: newStock }).eq('id', productId);
}

async function saveOrder(order) {
    const { data, error } = await sb.from('orders').insert(order).select().single();
    if (error) { console.error('Save order error:', error); return null; }
    return data;
}

async function getOrderByCode(code) {
    const { data } = await sb.from('orders').select('*').eq('code', code).single();
    return data;
}

// ===== TELEGRAM NOTIFICATION =====
async function sendTelegramNotification(order, items) {
    const { data: tokenRow } = await sb.from('settings').select('value').eq('key', 'tg_bot_token').single();
    const { data: chatRow } = await sb.from('settings').select('value').eq('key', 'tg_chat_id').single();

    const token = tokenRow?.value;
    const chatId = chatRow?.value;
    if (!token || !chatId) return;

    const itemLines = items.map(i => `  • ${i.product.name} ×${i.qty}`).join('\n');
    const adminUrl = window.location.href.replace('index.html', 'admin.html');

    const msg = [
        `🔔 *Đơn hàng mới!*`,
        `📋 Mã: \`${order.code}\``,
        `👤 ${order.customer_name}`,
        `📞 ${order.customer_phone}`,
        `📍 ${order.customer_address}`,
        ``,
        itemLines,
        ``,
        `💰 *Tổng: ${formatVND(order.total)}*`,
        `💳 ${order.payment === 'cod' ? 'COD' : 'Chuyển khoản'}`,
        ``,
        `[🔧 Mở Admin Panel](${adminUrl})`
    ].join('\n');

    try {
        await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_id: chatId,
                text: msg,
                parse_mode: 'Markdown',
                disable_web_page_preview: true
            })
        });
    } catch (e) {
        console.warn('Telegram notification failed:', e);
    }
}

// ===== RENDERING =====
function getCategories() {
    return ['Tất cả', ...new Set(state.products.map(p => p.category))];
}

function renderCategoryTabs(activeCategory = 'Tất cả') {
    const container = document.getElementById('category-tabs');
    container.innerHTML = getCategories()
        .map(cat => `<button class="cat-tab ${cat === activeCategory ? 'active' : ''}" data-cat="${cat}">${cat}</button>`)
        .join('');

    container.querySelectorAll('.cat-tab').forEach(btn => {
        btn.addEventListener('click', () => {
            renderCategoryTabs(btn.dataset.cat);
            renderProducts(btn.dataset.cat);
        });
    });
}

function renderProducts(category = 'Tất cả') {
    const grid = document.getElementById('product-grid');
    const filtered = category === 'Tất cả' ? state.products : state.products.filter(p => p.category === category);

    grid.innerHTML = filtered.map(p => {
        const qty = state.cart[p.id] || 0;
        const isOutOfStock = p.stock <= 0;
        const isLowStock = p.stock > 0 && p.stock <= 10;

        return `
      <div class="product-card ${isOutOfStock ? 'out-of-stock' : ''}" data-id="${p.id}">
        <img class="product-img" src="${p.image}" alt="${p.name}" loading="lazy">
        <div class="product-body">
          <div class="product-name">${p.name}</div>
          <div class="product-desc">${p.description || ''}</div>
          <div class="product-meta">
            <span class="product-price">${formatVND(p.price)}</span>
            <span class="product-stock ${isLowStock ? 'low' : ''}">
              ${isOutOfStock ? 'Hết hàng' : `Còn ${p.stock}`}
            </span>
          </div>
          <div class="qty-controls">
            <button class="qty-btn" data-action="dec" data-id="${p.id}" ${qty === 0 ? 'disabled' : ''}>−</button>
            <span class="qty-value">${qty}</span>
            <button class="qty-btn" data-action="inc" data-id="${p.id}" ${qty >= p.stock ? 'disabled' : ''}>+</button>
          </div>
        </div>
      </div>
    `;
    }).join('');

    grid.querySelectorAll('.qty-btn').forEach(btn => {
        btn.addEventListener('click', (e) => {
            e.stopPropagation();
            const id = parseInt(btn.dataset.id);
            const action = btn.dataset.action;
            updateCart(id, action);
        });
    });
}

function updateCart(productId, action) {
    const product = state.products.find(p => p.id === productId);
    if (!product) return;

    const current = state.cart[productId] || 0;

    if (action === 'inc') {
        if (current >= product.stock) {
            showToast('Đã đạt giới hạn tồn kho!');
            return;
        }
        state.cart[productId] = current + 1;
    } else if (action === 'dec') {
        if (current <= 0) return;
        state.cart[productId] = current - 1;
        if (state.cart[productId] === 0) delete state.cart[productId];
    }

    const card = document.querySelector(`.product-card[data-id="${productId}"]`);
    if (card) {
        const qtyEl = card.querySelector('.qty-value');
        qtyEl.classList.add('pop');
        setTimeout(() => qtyEl.classList.remove('pop'), 250);
    }

    renderProducts(document.querySelector('.cat-tab.active')?.dataset.cat || 'Tất cả');
    updateCartFloat();
}

function getCartItems() {
    return Object.entries(state.cart)
        .map(([id, qty]) => ({ product: state.products.find(p => p.id === parseInt(id)), qty }))
        .filter(item => item.product && item.qty > 0);
}

function getCartTotal() {
    return getCartItems().reduce((sum, item) => sum + item.product.price * item.qty, 0);
}

function getCartCount() {
    return Object.values(state.cart).reduce((sum, qty) => sum + qty, 0);
}

function updateCartFloat() {
    const float = document.getElementById('cart-float');
    const count = getCartCount();
    const total = getCartTotal();

    if (count === 0) {
        float.classList.add('hidden');
        document.getElementById('app-main').classList.remove('has-cart');
        return;
    }

    float.classList.remove('hidden');
    document.getElementById('app-main').classList.add('has-cart');
    document.getElementById('cart-count').textContent = count;
    document.getElementById('cart-total').textContent = formatVND(total);
}

// ===== ORDER SUMMARY =====
function renderOrderSummary(containerId) {
    const container = document.getElementById(containerId);
    const items = getCartItems();

    container.innerHTML = `
    ${items.map(item => `
      <div class="summary-item">
        <div>
          <span class="summary-item-name">${item.product.name}</span>
          <span class="summary-item-qty"> × ${item.qty}</span>
        </div>
        <span class="summary-item-price">${formatVND(item.product.price * item.qty)}</span>
      </div>
    `).join('')}
    <div class="summary-total">
      <span>Tổng cộng</span>
      <span class="total-value">${formatVND(getCartTotal())}</span>
    </div>
  `;
}

// ===== STEP NAVIGATION =====
function goToStep(step) {
    state.currentStep = step;

    document.querySelectorAll('#step-indicator .step').forEach((el, i) => {
        const s = i + 1;
        el.classList.toggle('active', s === step);
        el.classList.toggle('done', s < step);
    });
    document.querySelectorAll('#step-indicator .step-line').forEach((el, i) => {
        el.classList.toggle('done', i + 1 < step);
    });

    document.querySelectorAll('.step-content').forEach(el => el.classList.remove('active'));
    document.getElementById(`step-${step}`).classList.add('active');

    const cartFloat = document.getElementById('cart-float');
    if (step !== 1) {
        cartFloat.classList.add('hidden');
        document.getElementById('app-main').classList.remove('has-cart');
    } else {
        updateCartFloat();
    }

    if (step === 2) renderOrderSummary('order-summary');
    if (step === 3) {
        renderOrderSummary('payment-summary');
        document.getElementById('transfer-code').textContent = 'FH' + Date.now().toString().slice(-6);
    }

    window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ===== OTP SYSTEM (mock) =====
function initOTP() {
    const phoneInput = document.getElementById('cust-phone');
    const sendBtn = document.getElementById('btn-send-otp');
    const otpSection = document.getElementById('otp-section');
    const otpInput = document.getElementById('cust-otp');
    const otpHint = document.getElementById('otp-hint');
    const otpTimerEl = document.getElementById('otp-timer');
    const toPaymentBtn = document.getElementById('btn-to-payment');

    phoneInput.addEventListener('input', () => {
        const phone = phoneInput.value.replace(/\s+/g, '');
        sendBtn.disabled = !/^0\d{9,10}$/.test(phone);
        if (state.otpSent) {
            state.otpSent = false;
            state.otpVerified = false;
            otpSection.classList.add('hidden');
            otpInput.value = '';
            otpHint.textContent = '';
            toPaymentBtn.disabled = true;
            clearInterval(state.otpTimer);
        }
    });

    sendBtn.addEventListener('click', () => {
        if (sendBtn.disabled) return;

        state.otpCode = String(Math.floor(100000 + Math.random() * 900000));
        state.otpSent = true;
        state.otpVerified = false;

        otpSection.classList.remove('hidden');
        otpInput.value = '';
        otpInput.focus();
        otpHint.className = 'otp-hint';
        otpHint.textContent = `📱 Mã OTP demo: ${state.otpCode}`;

        sendBtn.disabled = true;
        let seconds = 60;
        otpTimerEl.textContent = `${seconds}s`;

        clearInterval(state.otpTimer);
        state.otpTimer = setInterval(() => {
            seconds--;
            otpTimerEl.textContent = `${seconds}s`;
            if (seconds <= 0) {
                clearInterval(state.otpTimer);
                otpTimerEl.textContent = '';
                sendBtn.disabled = false;
                sendBtn.textContent = 'Gửi lại';
            }
        }, 1000);

        showToast('Đã gửi mã OTP!');
    });

    otpInput.addEventListener('input', () => {
        const val = otpInput.value.trim();
        if (val.length === 6) {
            if (val === state.otpCode) {
                state.otpVerified = true;
                otpHint.className = 'otp-hint success';
                otpHint.textContent = '✅ Xác thực thành công!';
                otpInput.disabled = true;
                validateStep2();
            } else {
                otpHint.className = 'otp-hint error';
                otpHint.textContent = '❌ Mã OTP không đúng';
            }
        }
    });
}

function validateStep2() {
    const name = document.getElementById('cust-name').value.trim();
    const address = document.getElementById('cust-address').value.trim();
    const btn = document.getElementById('btn-to-payment');
    btn.disabled = !(name && address && state.otpVerified);
}

// ===== PAYMENT =====
function initPayment() {
    const radios = document.querySelectorAll('input[name="payment"]');
    const transferInfo = document.getElementById('transfer-info');

    radios.forEach(radio => {
        radio.addEventListener('change', () => {
            document.querySelectorAll('.payment-option').forEach(opt => opt.classList.remove('selected'));
            radio.closest('.payment-option').classList.add('selected');
            transferInfo.classList.toggle('hidden', radio.value !== 'transfer');
        });
    });
}

// ===== CONFIRM ORDER =====
async function confirmOrder() {
    const items = getCartItems();
    const paymentMethod = document.querySelector('input[name="payment"]:checked').value;
    const orderCode = 'FH' + Date.now().toString().slice(-8);

    state.customer = {
        name: document.getElementById('cust-name').value.trim(),
        address: document.getElementById('cust-address').value.trim(),
        phone: document.getElementById('cust-phone').value.trim(),
        note: document.getElementById('cust-note').value.trim()
    };

    // Decrement stock in Supabase
    for (const item of items) {
        const newStock = Math.max(0, item.product.stock - item.qty);
        item.product.stock = newStock;
        await updateProductStock(item.product.id, newStock);
    }

    // Build order record
    const order = {
        code: orderCode,
        customer_name: state.customer.name,
        customer_phone: state.customer.phone,
        customer_address: state.customer.address,
        customer_note: state.customer.note || null,
        items: items.map(i => ({ name: i.product.name, qty: i.qty, price: i.product.price })),
        total: getCartTotal(),
        payment: paymentMethod,
        status: 'received'
    };

    const saved = await saveOrder(order);
    if (!saved) { showToast('Lỗi lưu đơn hàng!'); return; }

    state.lastOrderCode = orderCode;

    // Render confirmation
    document.getElementById('confirm-details').innerHTML = `
    <p><strong>Mã đơn:</strong> ${orderCode}</p>
    <p><strong>Khách:</strong> ${state.customer.name}</p>
    <p><strong>SĐT:</strong> ${state.customer.phone}</p>
    <p><strong>Địa chỉ:</strong> ${state.customer.address}</p>
    ${state.customer.note ? `<p><strong>Ghi chú:</strong> ${state.customer.note}</p>` : ''}
    <hr style="border-color: var(--c-border); margin: 8px 0;">
    ${items.map(i => `<p>${i.product.name} × ${i.qty} — ${formatVND(i.product.price * i.qty)}</p>`).join('')}
    <p style="margin-top: 8px; font-size: 1.1rem;"><strong>Tổng: <span style="color: var(--c-accent);">${formatVND(getCartTotal())}</span></strong></p>
    <p><strong>Thanh toán:</strong> ${paymentMethod === 'cod' ? 'Tiền mặt (COD)' : 'Chuyển khoản'}</p>
  `;

    goToStep(4);
    startStatusTracking(orderCode);

    // Send Telegram notification (fire-and-forget)
    sendTelegramNotification(saved, items);
}

// ===== LIVE ORDER STATUS TRACKING =====
const STATUS_MAP = {
    'received': { label: 'Đã nhận đơn', icon: '📥', color: 'status-received' },
    'confirmed': { label: 'Đã xác nhận', icon: '✅', color: 'status-confirmed' },
    'done': { label: 'Hoàn thành', icon: '🎉', color: 'status-done' },
    'canceled': { label: 'Đã huỷ', icon: '❌', color: 'status-canceled' }
};

function updateStatusBadge(status) {
    const badge = document.getElementById('order-status-live');
    if (!badge) return;
    const info = STATUS_MAP[status] || STATUS_MAP['received'];
    badge.className = `order-status-badge ${info.color}`;
    badge.innerHTML = `<span class="status-dot"></span> ${info.icon} ${info.label}`;
}

function startStatusTracking(orderCode) {
    updateStatusBadge('received');

    // Supabase Realtime subscription
    sb.channel('order-status-' + orderCode)
        .on('postgres_changes',
            { event: 'UPDATE', schema: 'public', table: 'orders', filter: `code=eq.${orderCode}` },
            (payload) => {
                updateStatusBadge(payload.new.status);
            }
        )
        .subscribe();

    // Fallback polling every 5s
    clearInterval(state.statusPollTimer);
    state.statusPollTimer = setInterval(async () => {
        const order = await getOrderByCode(orderCode);
        if (order) updateStatusBadge(order.status);
    }, 5000);
}

function stopStatusTracking() {
    clearInterval(state.statusPollTimer);
    // Remove realtime channels
    sb.removeAllChannels();
}

// ===== TOAST =====
function showToast(message) {
    const existing = document.querySelector('.toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    document.body.appendChild(toast);
    setTimeout(() => toast.remove(), 2500);
}

// ===== STORE STATUS =====
function updateStoreStatus() {
    const overlay = document.getElementById('store-closed-overlay');
    const badge = document.getElementById('store-status-badge');

    if (!state.storeOpen) {
        overlay.classList.remove('hidden');
        badge.className = 'badge badge-closed';
        badge.innerHTML = '<span class="badge-dot"></span> Đã đóng';
    } else {
        overlay.classList.add('hidden');
        badge.className = 'badge badge-open';
        badge.innerHTML = '<span class="badge-dot"></span> Đang mở đơn';
    }
}

// ===== INIT =====
async function init() {
    // Initialize Supabase
    sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

    // Show loading
    document.getElementById('product-grid').innerHTML = '<div style="text-align:center;padding:40px;color:var(--c-text-dim);">Đang tải...</div>';

    // Load data from Supabase
    await Promise.all([loadProducts(), loadStoreStatus()]);

    updateStoreStatus();
    renderCategoryTabs();
    renderProducts();
    updateCartFloat();
    initOTP();
    initPayment();

    // Step navigation buttons
    document.getElementById('btn-to-info').addEventListener('click', () => {
        if (getCartCount() === 0) {
            showToast('Vui lòng chọn ít nhất 1 sản phẩm!');
            return;
        }
        goToStep(2);
    });

    document.getElementById('btn-back-menu').addEventListener('click', () => goToStep(1));

    document.getElementById('btn-to-payment').addEventListener('click', () => {
        goToStep(3);
    });

    document.getElementById('btn-back-info').addEventListener('click', () => goToStep(2));

    document.getElementById('btn-confirm').addEventListener('click', () => {
        confirmOrder();
    });

    document.getElementById('btn-new-order').addEventListener('click', () => {
        state.cart = {};
        state.otpSent = false;
        state.otpVerified = false;
        state.otpCode = '';
        state.lastOrderCode = null;
        stopStatusTracking();
        document.getElementById('customer-form').reset();
        document.getElementById('otp-section').classList.add('hidden');
        document.getElementById('cust-otp').disabled = false;
        document.getElementById('btn-to-payment').disabled = true;
        document.getElementById('btn-send-otp').disabled = true;
        document.getElementById('btn-send-otp').textContent = 'Gửi OTP';
        clearInterval(state.otpTimer);
        loadProducts().then(() => {
            renderProducts();
            goToStep(1);
        });
    });

    // Validate step 2 on input
    document.getElementById('cust-name').addEventListener('input', validateStep2);
    document.getElementById('cust-address').addEventListener('input', validateStep2);

    // Realtime: listen for store status changes
    sb.channel('settings-changes')
        .on('postgres_changes',
            { event: 'UPDATE', schema: 'public', table: 'settings', filter: 'key=eq.store_open' },
            (payload) => {
                state.storeOpen = payload.new.value === 'true';
                updateStoreStatus();
            }
        )
        .subscribe();

    // Realtime: listen for stock changes
    sb.channel('product-changes')
        .on('postgres_changes',
            { event: 'UPDATE', schema: 'public', table: 'products' },
            async () => {
                await loadProducts();
                renderProducts(document.querySelector('.cat-tab.active')?.dataset.cat || 'Tất cả');
                updateCartFloat();
            }
        )
        .subscribe();
}

document.addEventListener('DOMContentLoaded', init);
