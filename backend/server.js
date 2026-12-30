const express = require('express');
const http = require('http');
const cors = require('cors');
const { Server } = require('socket.io');
const crypto = require('crypto');

const app = express();
app.use(cors({ origin: process.env.CLIENT_ORIGIN ? process.env.CLIENT_ORIGIN.split(',') : '*' }));
app.get('/', (_req, res) => res.json({ service: 'UNO multiplayer server', status: 'ok' }));
app.get('/health', (_req, res) => res.json({ status: 'healthy' }));
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: process.env.CLIENT_ORIGIN ? process.env.CLIENT_ORIGIN.split(',') : '*', methods: ['GET', 'POST'] },
  pingInterval: 25000,
  pingTimeout: 20000
});

const rooms = new Map();
const COLORS = ['red', 'yellow', 'green', 'blue'];
const MAX_PLAYERS = 6;
const MIN_PLAYERS = 2;

function makeDeck() {
  const deck = [];
  let n = 0;
  for (const color of COLORS) {
    deck.push({ id: `c${n++}`, color, value: '0' });
    for (let value = 1; value <= 9; value++) {
      deck.push({ id: `c${n++}`, color, value: String(value) });
      deck.push({ id: `c${n++}`, color, value: String(value) });
    }
    for (const value of ['skip', 'reverse', 'draw2']) {
      deck.push({ id: `c${n++}`, color, value });
      deck.push({ id: `c${n++}`, color, value });
    }
  }
  for (let i = 0; i < 4; i++) deck.push({ id: `c${n++}`, color: 'wild', value: 'wild' });
  for (let i = 0; i < 4; i++) deck.push({ id: `c${n++}`, color: 'wild', value: 'wild4' });
  return shuffle(deck);
}
function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}
function makeRoomId() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let id;
  do { id = Array.from({ length: 6 }, () => chars[Math.floor(Math.random() * chars.length)]).join(''); }
  while (rooms.has(id));
  return id;
}
function playerBySocket(room, socketId) { return room.players.find(p => p.socketId === socketId); }
function currentPlayer(room) { return room.players[room.currentIndex]; }
function canPlay(card, room) {
  const top = room.discard[room.discard.length - 1];
  return card.color === 'wild' || card.color === room.currentColor || card.value === top.value;
}
function drawOne(room) {
  if (room.drawPile.length === 0) {
    if (room.discard.length <= 1) return null;
    const top = room.discard.pop();
    room.drawPile = shuffle(room.discard.splice(0));
    room.discard = [top];
  }
  return room.drawPile.pop() || null;
}
function drawMany(room, player, count) {
  for (let i = 0; i < count; i++) {
    const card = drawOne(room);
    if (card) player.hand.push(card);
  }
}
function nextIndex(room, steps = 1) {
  let idx = room.currentIndex;
  for (let i = 0; i < steps; i++) idx = (idx + room.direction + room.players.length) % room.players.length;
  return idx;
}
function publicState(room, player) {
  const top = room.discard[room.discard.length - 1] || null;
  return {
    roomId: room.id,
    status: room.status,
    hostId: room.hostId,
    players: room.players.map(p => ({ id: p.id, name: p.name, handCount: p.hand.length, connected: p.connected, isHost: p.id === room.hostId })),
    myPlayerId: player.id,
    myHand: player.hand,
    topCard: top,
    currentColor: room.currentColor,
    currentPlayerId: room.status === 'playing' ? currentPlayer(room).id : null,
    direction: room.direction,
    drawPileCount: room.drawPile.length,
    discardPileCount: room.discard.length,
    hasDrawn: room.hasDrawn && room.drawnBy === player.id,
    drawnCardId: room.drawnBy === player.id ? room.drawnCardId : null,
    unoPendingPlayerId: room.unoPendingPlayerId,
    winnerId: room.winnerId,
    message: room.message || ''
  };
}
function broadcast(room) {
  for (const p of room.players) {
    if (p.connected && p.socketId) io.to(p.socketId).emit('game:state', publicState(room, p));
  }
}
function sendError(socket, message) { socket.emit('game:error', message); }
function getRoomAndPlayer(socket) {
  for (const room of rooms.values()) {
    const player = playerBySocket(room, socket.id);
    if (player) return { room, player };
  }
  return {};
}
function advanceTurn(room, steps = 1) {
  room.currentIndex = nextIndex(room, steps);
  room.hasDrawn = false;
  room.drawnBy = null;
  room.drawnCardId = null;
}
function applyPenaltyIfUnoUncalled(room, actor) {
  if (room.unoPendingPlayerId && room.unoPendingPlayerId !== actor.id) {
    // A player may catch the UNO caller explicitly. The pending call remains until caught or the player acts.
  }
}

io.on('connection', socket => {
  socket.emit('server:hello', { maxPlayers: MAX_PLAYERS, minPlayers: MIN_PLAYERS });

  socket.on('room:create', ({ name } = {}) => {
    const playerName = String(name || '').trim().slice(0, 18);
    if (!playerName) return sendError(socket, 'Please enter your name.');
    const id = makeRoomId();
    const player = { id: crypto.randomUUID(), token: crypto.randomUUID(), socketId: socket.id, name: playerName, hand: [], connected: true };
    const room = { id, hostId: player.id, players: [player], status: 'waiting', drawPile: [], discard: [], currentIndex: 0, currentColor: null, direction: 1, hasDrawn: false, drawnBy: null, drawnCardId: null, unoPendingPlayerId: null, winnerId: null, message: 'Waiting for players to join.' };
    rooms.set(id, room);
    socket.join(id);
    socket.emit('room:joined', { roomId: id, playerToken: player.token });
    broadcast(room);
  });

  socket.on('room:join', ({ roomId, name } = {}) => {
    const id = String(roomId || '').trim().toUpperCase();
    const playerName = String(name || '').trim().slice(0, 18);
    const room = rooms.get(id);
    if (!playerName) return sendError(socket, 'Please enter your name.');
    if (!room) return sendError(socket, 'Room not found. Check the room code.');
    if (room.status !== 'waiting') return sendError(socket, 'This game has already started.');
    if (room.players.length >= MAX_PLAYERS) return sendError(socket, 'This room is full (6/6).');
    if (room.players.some(p => p.name.toLowerCase() === playerName.toLowerCase())) return sendError(socket, 'That name is already taken in this room.');
    const player = { id: crypto.randomUUID(), token: crypto.randomUUID(), socketId: socket.id, name: playerName, hand: [], connected: true };
    room.players.push(player);
    socket.join(id);
    socket.emit('room:joined', { roomId: id, playerToken: player.token });
    room.message = `${playerName} joined the room.`;
    broadcast(room);
  });

  socket.on('room:reconnect', ({ roomId, playerToken } = {}) => {
    const room = rooms.get(String(roomId || '').toUpperCase());
    const player = room && room.players.find(p => p.token === playerToken);
    if (!room || !player) return sendError(socket, 'Could not restore your seat. Please create or join a room again.');
    if (player.connected && player.socketId !== socket.id) return sendError(socket, 'This player is already connected elsewhere.');
    player.socketId = socket.id;
    player.connected = true;
    socket.join(room.id);
    socket.emit('room:joined', { roomId: room.id, playerToken: player.token });
    room.message = `${player.name} reconnected.`;
    broadcast(room);
  });

  socket.on('game:start', () => {
    const { room, player } = getRoomAndPlayer(socket);
    if (!room || !player) return sendError(socket, 'Join a room first.');
    if (player.id !== room.hostId) return sendError(socket, 'Only the host can start the game.');
    if (room.status !== 'waiting') return sendError(socket, 'The game has already started.');
    if (room.players.length < MIN_PLAYERS) return sendError(socket, 'At least 2 players are needed to start.');
    if (room.players.some(p => !p.connected)) return sendError(socket, 'All players must be connected before starting.');
    room.drawPile = makeDeck();
    room.discard = [];
    room.players.forEach(p => { p.hand = []; for (let i = 0; i < 7; i++) p.hand.push(drawOne(room)); });
    let first = drawOne(room);
    while (first && first.color === 'wild') { room.drawPile.unshift(first); shuffle(room.drawPile); first = drawOne(room); }
    room.discard.push(first);
    room.currentColor = first.color;
    room.currentIndex = 0;
    room.direction = 1;
    room.status = 'playing';
    room.winnerId = null;
    room.unoPendingPlayerId = null;
    room.message = 'Game started. Good luck!';
    broadcast(room);
  });

  socket.on('game:restart', () => {
    const { room, player } = getRoomAndPlayer(socket);
    if (!room || !player) return sendError(socket, 'Join a room first.');
    if (player.id !== room.hostId) return sendError(socket, 'Only the host can start another round.');
    if (room.status !== 'finished') return sendError(socket, 'The current round is not finished yet.');
    if (room.players.some(p => !p.connected)) return sendError(socket, 'All players must be connected before starting another round.');
    room.drawPile = makeDeck();
    room.discard = [];
    room.players.forEach(p => { p.hand = []; for (let i = 0; i < 7; i++) p.hand.push(drawOne(room)); });
    let first = drawOne(room);
    while (first && first.color === 'wild') { room.drawPile.unshift(first); shuffle(room.drawPile); first = drawOne(room); }
    room.discard.push(first);
    room.currentColor = first.color;
    room.currentIndex = 0;
    room.direction = 1;
    room.hasDrawn = false;
    room.drawnBy = null;
    room.drawnCardId = null;
    room.unoPendingPlayerId = null;
    room.winnerId = null;
    room.status = 'playing';
    room.message = 'A new round has started!';
    broadcast(room);
  });

  socket.on('card:play', ({ cardId, chosenColor } = {}) => {
    const { room, player } = getRoomAndPlayer(socket);
    if (!room || room.status !== 'playing') return sendError(socket, 'There is no active game.');
    if (currentPlayer(room).id !== player.id) return sendError(socket, 'It is not your turn.');
    const index = player.hand.findIndex(c => c.id === cardId);
    if (index < 0) return sendError(socket, 'That card is not in your hand.');
    const card = player.hand[index];
    if (!canPlay(card, room)) return sendError(socket, 'You can only play a matching color, number, or a wild card.');
    if (card.color === 'wild' && !COLORS.includes(chosenColor)) return sendError(socket, 'Choose a color for your wild card.');
    if (room.unoPendingPlayerId === player.id) room.unoPendingPlayerId = null;
    player.hand.splice(index, 1);
    room.discard.push(card);
    room.currentColor = card.color === 'wild' ? chosenColor : card.color;
    room.hasDrawn = false; room.drawnBy = null; room.drawnCardId = null;

    if (player.hand.length === 0) {
      room.status = 'finished'; room.winnerId = player.id; room.message = `${player.name} wins!`;
      broadcast(room); return;
    }
    room.unoPendingPlayerId = player.hand.length === 1 ? player.id : null;

    let steps = 1;
    if (card.value === 'skip') steps = 2;
    if (card.value === 'reverse') {
      room.direction *= -1;
      steps = room.players.length === 2 ? 2 : 1;
    }
    if (card.value === 'draw2' || card.value === 'wild4') {
      const target = room.players[nextIndex(room, 1)];
      const amount = card.value === 'draw2' ? 2 : 4;
      drawMany(room, target, amount);
      steps = 2;
      room.message = `${target.name} draws ${amount} cards.`;
    } else {
      room.message = `${player.name} played ${card.value === 'skip' ? 'Skip' : card.value === 'reverse' ? 'Reverse' : card.value}.`;
    }
    advanceTurn(room, steps);
    broadcast(room);
  });

  socket.on('card:draw', () => {
    const { room, player } = getRoomAndPlayer(socket);
    if (!room || room.status !== 'playing') return sendError(socket, 'There is no active game.');
    if (currentPlayer(room).id !== player.id) return sendError(socket, 'It is not your turn.');
    if (room.hasDrawn && room.drawnBy === player.id) return sendError(socket, 'You have already drawn a card this turn.');
    const card = drawOne(room);
    if (!card) return sendError(socket, 'There are no cards left to draw.');
    player.hand.push(card);
    if (canPlay(card, room)) {
      room.hasDrawn = true; room.drawnBy = player.id; room.drawnCardId = card.id;
      room.message = `${player.name} drew a playable card. Play it or pass.`;
    } else {
      room.message = `${player.name} drew a card and ended their turn.`;
      advanceTurn(room, 1);
    }
    broadcast(room);
  });

  socket.on('turn:pass', () => {
    const { room, player } = getRoomAndPlayer(socket);
    if (!room || room.status !== 'playing') return sendError(socket, 'There is no active game.');
    if (currentPlayer(room).id !== player.id) return sendError(socket, 'It is not your turn.');
    if (!room.hasDrawn || room.drawnBy !== player.id) return sendError(socket, 'Draw a card before passing.');
    room.message = `${player.name} passed their turn.`;
    advanceTurn(room, 1);
    broadcast(room);
  });

  socket.on('uno:call', () => {
    const { room, player } = getRoomAndPlayer(socket);
    if (!room || room.status !== 'playing') return sendError(socket, 'There is no active game.');
    if (player.hand.length !== 1) return sendError(socket, 'You can call UNO when you have exactly one card.');
    if (room.unoPendingPlayerId !== player.id) return sendError(socket, 'You do not need to call UNO right now.');
    room.unoPendingPlayerId = null;
    room.message = `${player.name} called UNO!`;
    broadcast(room);
  });

  socket.on('uno:catch', () => {
    const { room, player } = getRoomAndPlayer(socket);
    if (!room || room.status !== 'playing') return sendError(socket, 'There is no active game.');
    const offender = room.players.find(p => p.id === room.unoPendingPlayerId);
    if (!offender || offender.id === player.id) return sendError(socket, 'There is no uncalled UNO to catch.');
    drawMany(room, offender, 2);
    room.unoPendingPlayerId = null;
    room.message = `${player.name} caught ${offender.name}! ${offender.name} draws 2 cards.`;
    broadcast(room);
  });

  socket.on('room:leave', () => {
    const { room, player } = getRoomAndPlayer(socket);
    if (!room || !player) return;
    if (room.status === 'waiting') {
      room.players = room.players.filter(p => p.id !== player.id);
      if (room.players.length === 0) rooms.delete(room.id);
      else {
        if (room.hostId === player.id) room.hostId = room.players[0].id;
        room.message = `${player.name} left the room.`;
        broadcast(room);
      }
    } else {
      player.connected = false;
      player.socketId = null;
      room.message = `${player.name} disconnected. They can reconnect using the same browser.`;
      broadcast(room);
    }
    socket.leave(room.id);
  });

  socket.on('disconnect', () => {
    const { room, player } = getRoomAndPlayer(socket);
    if (!room || !player) return;
    if (room.status === 'waiting') {
      room.players = room.players.filter(p => p.id !== player.id);
      if (room.players.length === 0) rooms.delete(room.id);
      else {
        if (room.hostId === player.id) room.hostId = room.players[0].id;
        room.message = `${player.name} disconnected and left the room.`;
        broadcast(room);
      }
    } else {
      player.connected = false;
      player.socketId = null;
      room.message = `${player.name} disconnected. Waiting for reconnection.`;
      broadcast(room);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`UNO server listening on port ${PORT}`));
