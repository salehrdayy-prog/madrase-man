// ============================================================
// messenger.js - منطق پیام‌رسان (چت زنده)
// ============================================================

const session = JSON.parse(localStorage.getItem('session'));
let currentUser = JSON.parse(localStorage.getItem('loggedInUser'));
let activeChatUserId = null;
let pollInterval = null;

const contactList = document.getElementById('contactList');
const chatMessages = document.getElementById('chatMessages');
const chatHeader = document.getElementById('chatHeader');
const chatInputArea = document.getElementById('chatInputArea');
const messageInput = document.getElementById('messageInput');
const emptyChat = document.getElementById('emptyChat');
const chatName = document.getElementById('chatName');

// ==================== INIT ====================
document.addEventListener('DOMContentLoaded', async () => {
    if (!session || !currentUser) {
        window.location.href = 'login.html';
        return;
    }

    if (currentUser.role === 'admin') {
        // اگر ادمین است، لیست کاربران را بارگذاری کن
        loadContacts();
        // هر ۵ ثانیه لیست را آپدیت کن
        setInterval(loadContacts, 5000);
    } else {
        // اگر کاربر عادی است، مستقیم چت با ادمین را باز کن
        activeChatUserId = session.id;
        document.getElementById('sidebar').classList.add('hidden'); // در موبایل سایدبار مخفی باشد
        openChat(session.id, 'پشتیبانی نابغه‌کد');
    }
});

// ==================== SIDEBAR (برای موبایل) ====================
function showSidebar() {
    document.getElementById('sidebar').classList.remove('hidden');
    document.getElementById('chatHeader').style.display = 'none';
    document.getElementById('chatMessages').style.display = 'none';
    document.getElementById('chatInputArea').style.display = 'none';
}

// ==================== LOAD CONTACTS (فقط ادمین) ====================
async function loadContacts() {
    if (currentUser.role !== 'admin') return;
    
    const res = await getMessengerContacts();
    if (!res.ok || !res.data.contacts) return;

    const contacts = res.data.contacts;
    
    if (contacts.length === 0) {
        contactList.innerHTML = '<p style="text-align:center; color:#8aa3c9; padding:20px; font-size:13px;">هنوز پیامی از کاربران دریافت نشده.</p>';
        return;
    }

    contactList.innerHTML = contacts.map(c => `
        <div class="contact-item ${c.id === activeChatUserId ? 'active' : ''}" onclick="openChat(${c.id}, '${c.name}')">
            <div class="contact-avatar">👤</div>
            <div class="contact-info">
                <div class="contact-name">${c.name}</div>
                <div class="contact-last-msg">${c.last_message || '...'}</div>
            </div>
            ${c.unread_count > 0 ? `<div class="unread-badge">${c.unread_count}</div>` : ''}
        </div>
    `).join('');
}

// ==================== OPEN CHAT ====================
async function openChat(userId, userName) {
    activeChatUserId = userId;
    chatName.innerText = userName;

    // نمایش بخش چت
    document.getElementById('sidebar').classList.add('hidden'); // بستن سایدبار در موبایل
    chatHeader.style.display = 'flex';
    chatMessages.style.display = 'flex';
    chatInputArea.style.display = 'flex';
    emptyChat.style.display = 'none';

    // لود کردن پیام‌ها
    await loadMessages();

    // اسکرول به پایین
    chatMessages.scrollTop = chatMessages.scrollHeight;

    // شروع Polling برای پیام‌های جدید
    if (pollInterval) clearInterval(pollInterval);
    pollInterval = setInterval(loadMessages, 3000); // هر ۳ ثانیه چک کن
}

// ==================== LOAD MESSAGES ====================
async function loadMessages() {
    if (!activeChatUserId) return;

    const res = await getChatHistory(activeChatUserId);
    if (!res.ok || !res.data.messages) return;

    const msgs = res.data.messages;

    // فقط اگر تعداد پیام‌ها تغییر کرده، رفرش کن (برای جلوگیری از پرش صفحه)
    if (chatMessages.children.length !== msgs.length) {
        chatMessages.innerHTML = '';

        if (msgs.length === 0) {
            chatMessages.innerHTML = '<p style="text-align:center; color:#8aa3c9; font-size:13px; margin-top:20px;">هنوز پیامی رد و بدل نشده. اولین پیام را بفرستید!</p>';
            return;
        }

        msgs.forEach(m => {
            const isMine = (currentUser.role === 'admin' && m.sender === 'admin') || (currentUser.role !== 'admin' && m.sender === 'user');
            
            const bubble = document.createElement('div');
            bubble.className = `msg-bubble ${isMine ? 'outgoing' : 'incoming'}`;
            bubble.innerHTML = `
                ${m.text}
                <span class="msg-time">${m.date || ''}</span>
            `;
            chatMessages.appendChild(bubble);
        });

        // اسکرول به پایین
        chatMessages.scrollTop = chatMessages.scrollHeight;
    }
}

// ==================== SEND MESSAGE ====================
async function sendMessage() {
    const text = messageInput.value.trim();
    if (!text || !activeChatUserId) return;

    messageInput.value = '';
    
    // تعیین فرستنده
    const sender = currentUser.role === 'admin' ? 'admin' : 'user';

    // ارسال به سرور
    const res = await sendMessengerMessage(activeChatUserId, sender, text);

    if (res.ok) {
        // بلافاصله پیام رو لود کن
        chatMessages.children.length = 0; // برای اجبار به رفرش
        await loadMessages();
    } else {
        alert('خطا در ارسال پیام');
    }
}