// server.js
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');

// Create uploads folder if not exists
const uploadDir = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

// Multer setup for file uploads
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => cb(null, Date.now() + '-' + file.originalname)
});
const upload = multer({ storage });

const app = express();
const server = http.createServer(app);

// Allow CORS for socket.io during local testing
const io = new Server(server, { cors: { origin: '*' } });

app.use(cors());
app.use(express.static(path.join(__dirname, 'public')));

// File upload endpoint
app.post('/upload', upload.single('file'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  res.json({ media: `/uploads/${req.file.filename}`, type: req.file.mimetype });
});

// Chat logic
const users = new Map(); // socketId -> displayName
const history = [];
const HISTORY_LIMIT = 100;

function addMessage(msg) {
  history.push(msg);
  if (history.length > HISTORY_LIMIT) history.shift();
}

io.on('connection', (socket) => {
  let displayName = null;

  socket.on('join', ({ name }) => {
    displayName = String(name || 'Guest').slice(0, 32);
    users.set(socket.id, displayName);

    // send updated user list (id + name)
    io.emit('users', Array.from(users.entries()).map(([id, name]) => ({ id, name })));

    // send history to the newly connected socket
    socket.emit('history', history);

    const joinMsg = { type: 'system', text: `${displayName} joined`, at: Date.now() };
    addMessage(joinMsg);
    socket.broadcast.emit('message', joinMsg);
  });

  socket.on('message', (data) => {
    if (!displayName) return;
    let msg;
    try {
      const parsed = typeof data === 'string' ? JSON.parse(data) : data;
      if (parsed.media) {
        msg = { type: 'user', name: displayName, at: Date.now(), media: { media: parsed.media, type: parsed.type } };
      } else {
        const safe = String(parsed.text || data || '').slice(0, 1000);
        if (!safe.trim()) return;
        msg = { type: 'user', text: safe, name: displayName, at: Date.now() };
      }
    } catch {
      const safe = String(data || '').slice(0, 1000);
      if (!safe.trim()) return;
      msg = { type: 'user', text: safe, name: displayName, at: Date.now() };
    }
    addMessage(msg);
    io.emit('message', msg);
  });

  socket.on('typing', (isTyping) => {
    if (!displayName) return;
    socket.broadcast.emit('typing', { name: displayName, isTyping });
  });

  // WebRTC signaling for one-to-one calls
  // Offer: server forwards offer + include sender id + name
  socket.on('webrtc-offer', ({ offer, to }) => {
    if (!to) return;
    io.to(to).emit('webrtc-offer', { offer, from: socket.id, name: users.get(socket.id) || 'Unknown' });
  });

  // Answer: include sender id so callee can map
  socket.on('webrtc-answer', ({ answer, to }) => {
    if (!to) return;
    io.to(to).emit('webrtc-answer', { answer, from: socket.id });
  });

  // ICE candidate: forward with sender id
  socket.on('webrtc-candidate', ({ candidate, to }) => {
    if (!to) return;
    io.to(to).emit('webrtc-candidate', { candidate, from: socket.id });
  });

  // Call rejected
  socket.on('call-rejected', ({ to }) => {
    if (!to) return;
    io.to(to).emit('call-rejected', { from: socket.id });
  });

  // End call: if `to` provided, forward only to that peer, otherwise broadcast to others
  socket.on('end-call', (payload) => {
    // payload may be { to: "<id>" } or undefined
    const to = payload && payload.to;
    if (typeof to === 'string') {
      io.to(to).emit('end-call', { from: socket.id });
    } else {
      socket.broadcast.emit('end-call', { from: socket.id });
    }
  });

  socket.on('disconnect', () => {
    if (!displayName) return;
    users.delete(socket.id);
    io.emit('users', Array.from(users.entries()).map(([id, name]) => ({ id, name })));
    const leaveMsg = { type: 'system', text: `${displayName} left`, at: Date.now() };
    addMessage(leaveMsg);
    socket.broadcast.emit('message', leaveMsg);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`✅ Chat server running on http://localhost:${PORT}`);
});
