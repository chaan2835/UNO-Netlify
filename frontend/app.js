
const SERVER_URL = window.UNO_SERVER_URL || 'http://localhost:3000';

const socket = io(SERVER_URL, {
  autoConnect: true,
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 1000
});

const $ = id => document.getElementById(id);

let activeTab = 'create';
let state = null;
let savedSession = null;
let pendingWildCardId = null;
let toastTimer;

// Load saved player session.
try {
  savedSession = JSON.parse(
    localStorage.getItem('unoSession') || 'null'
  );
} catch {
  savedSession = null;
}

// Detect room code from a shared invitation URL.
const sharedRoomCode = new URLSearchParams(window.location.search)
  .get('room')
  ?.trim()
  .toUpperCase();

if (sharedRoomCode && /^[A-Z0-9]{6}$/.test(sharedRoomCode)) {
  // Shared invitation takes priority over an old saved session.
  localStorage.removeItem('unoSession');
  savedSession = null;

  activeTab = 'join';

  $('roomCode').value = sharedRoomCode;

  document.querySelectorAll('.tab').forEach(tab => {
    tab.classList.toggle('active', tab.dataset.tab === 'join');
  });

  $('joinCodeWrap').classList.remove('hidden');

  $('roomSubmit').innerHTML =
    'Join room <span>↗</span>';
}

// Show notification messages.
function toast(message) {
  $('toast').textContent = message;
  $('toast').classList.add('show');

  clearTimeout(toastTimer);

  toastTimer = setTimeout(() => {
    $('toast').classList.remove('show');
  }, 2600);
}

// Switch between application screens.
function showView(view) {
  $('lobbyView').classList.toggle('hidden', view !== 'lobby');
  $('roomView').classList.toggle('hidden', view !== 'room');
  $('gameView').classList.toggle('hidden', view !== 'game');
}

// Prevent HTML injection when displaying player names.
function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, ch => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

// Get the display label for a card.
function cardLabel(card) {
  if (card.value === 'skip') return '⊘';
  if (card.value === 'reverse') return '↻';
  if (card.value === 'draw2') return '+2';
  if (card.value === 'wild') return '✦';
  if (card.value === 'wild4') return '+4';

  return card.value;
}

function cardCorner(card) {
  return card.value === 'wild'
    ? 'W'
    : card.value === 'wild4'
      ? '+4'
      : cardLabel(card);
}

// Check whether it is the current player's turn.
function isMyTurn() {
  return !!state &&
    state.currentPlayerId === state.myPlayerId &&
    state.status === 'playing';
}

// Update connection indicator.
function setConnection(online, text) {
  $('connection').classList.toggle('online', online);
  $('connection').classList.toggle('offline', !online);
  $('connectionText').textContent = text;
}

// ==========================================
// SOCKET CONNECTION EVENTS
// ==========================================

socket.on('connect', () => {
  setConnection(true, 'Connected');

  if (
    savedSession &&
    savedSession.roomId &&
    savedSession.playerToken
  ) {
    socket.emit('room:reconnect', savedSession);
  }
});

socket.on('disconnect', () => {
  setConnection(false, 'Reconnecting…');
});

socket.on('connect_error', () => {
  setConnection(false, 'Server unavailable');
});

socket.on('game:error', message => {
  toast(message);
});

// Successfully joined or created a room.
socket.on('room:joined', data => {
  savedSession = {
    roomId: data.roomId,
    playerToken: data.playerToken
  };

  localStorage.setItem(
    'unoSession',
    JSON.stringify(savedSession)
  );

  toast(`Joined room ${data.roomId}`);
});

// Receive updated game state from the server.
socket.on('game:state', nextState => {
  state = nextState;

  if (state.status === 'waiting') {
    showView('room');
    renderRoom();
  } else {
    showView('game');
    renderGame();
  }
});

// ==========================================
// ROOM SCREEN
// ==========================================

function renderRoom() {
  $('roomCodeDisplay').textContent = state.roomId;

  $('playerCount').textContent =
    `${state.players.length}/6`;

  $('roomStatusLabel').textContent =
    state.players.length >= 6
      ? 'ROOM FULL'
      : 'WAITING FOR PLAYERS';

  const slots = [];

  for (let i = 0; i < 6; i++) {
    const p = state.players[i];

    if (p) {
      slots.push(`
        <div class="player-slot">
          <div class="player-avatar">
            ${escapeHtml(p.name.slice(0, 1).toUpperCase())}
          </div>

          <div>
            <strong>
              ${escapeHtml(p.name)}${p.isHost ? ' 👑' : ''}
            </strong>

            <small>
              ${p.connected
                ? '● Connected'
                : '○ Reconnecting…'}
            </small>
          </div>
        </div>
      `);
    } else {
      slots.push(`
        <div class="player-slot empty">
          ＋ Waiting for player
        </div>
      `);
    }
  }

  $('playerSlots').innerHTML = slots.join('');

  const me = state.players.find(
    p => p.id === state.myPlayerId
  );

  const isHost = me && me.isHost;

  $('startGame').classList.toggle('hidden', !isHost);

  $('startGame').disabled =
    !isHost ||
    state.players.length < 2 ||
    state.players.some(p => !p.connected);

  $('roomHint').textContent = isHost
    ? 'You are the host. Start when at least 2 players have joined.'
    : 'Share the room code with friends. The host will start the game.';
}

// ==========================================
// GAME SCREEN
// ==========================================

function renderGame() {
  $('gameRoomCode').textContent = state.roomId;

  $('drawCount').textContent =
    `${state.drawPileCount} CARDS LEFT`;

  $('directionIndicator').textContent =
    state.direction === 1 ? '↻' : '↺';

  const me = state.players.find(
    p => p.id === state.myPlayerId
  );

  $('myName').textContent =
    me ? me.name : 'Your cards';

  $('gameMessage').textContent =
    state.message || '';

  const active = state.players.find(
    p => p.id === state.currentPlayerId
  );

  $('turnBanner').textContent =
    state.status === 'finished'
      ? 'GAME OVER'
      : isMyTurn()
        ? 'Your turn!'
        : `${active ? active.name : 'Player'}’s turn`;

  // Display opponents.
  $('opponents').innerHTML = state.players
    .filter(p => p.id !== state.myPlayerId)
    .map(p => `
      <div class="opponent ${p.id === state.currentPlayerId ? 'active' : ''}">
        <span class="opponent-name">
          ${escapeHtml(p.name)} ${p.isHost ? '👑' : ''}
        </span>

        <span class="opponent-count">
          🂠 ${p.handCount} cards
        </span>

        <span class="opponent-status">
          ${p.connected
            ? (p.id === state.currentPlayerId
              ? 'PLAYING NOW'
              : 'IN GAME')
            : 'RECONNECTING'}
        </span>
      </div>
    `)
    .join('');

  // Display top discard card.
  const top = state.topCard;

  $('topCard').className =
    `playing-card ${top ? top.color : ''}`;

  $('topCard').textContent =
    top ? cardLabel(top) : '';

  $('topCard').title =
    top ? `${top.color} ${top.value}` : '';

  // Display player's hand.
  $('myHand').innerHTML = state.myHand
    .map(card => {
      const playable =
        isMyTurn() &&
        (!state.hasDrawn || state.drawnCardId === card.id);

      const drawn = state.drawnCardId === card.id;

      return `
        <button
          class="uno-card ${card.color} ${drawn ? 'just-drawn' : ''}"
          data-card-id="${escapeHtml(card.id)}"
          data-corner="${escapeHtml(cardCorner(card))}"
          ${playable ? '' : 'disabled'}
          title="${escapeHtml(card.color)} ${escapeHtml(card.value)}"
        >
          ${cardLabel(card)}
        </button>
      `;
    })
    .join('');

  $('drawCard').disabled =
    !isMyTurn() || state.hasDrawn;

  $('passTurn').classList.toggle(
    'hidden',
    !(isMyTurn() && state.hasDrawn)
  );

  $('callUno').classList.toggle(
    'hidden',
    !(
      state.myHand.length === 1 &&
      state.unoPendingPlayerId === state.myPlayerId
    )
  );

  $('catchUno').classList.toggle(
    'hidden',
    !(
      state.unoPendingPlayerId &&
      state.unoPendingPlayerId !== state.myPlayerId
    )
  );

  $('winnerBanner').classList.toggle(
    'hidden',
    state.status !== 'finished'
  );

  if (state.status === 'finished') {
    const winner = state.players.find(
      p => p.id === state.winnerId
    );

    $('winnerText').textContent =
      `${winner ? winner.name : 'Someone'} wins!`;

    const isHost =
      state.hostId === state.myPlayerId;

    $('backToRoom').textContent =
      isHost ? 'Play another round' : 'Waiting for host';

    $('backToRoom').disabled = !isHost;
  }
}

// ==========================================
// CREATE / JOIN ROOM
// ==========================================

$('roomForm').addEventListener('submit', event => {
  event.preventDefault();

  const name = $('playerName').value.trim();

  if (!name) {
    return toast('Enter your name first.');
  }

  if (!socket.connected) {
    return toast('Not connected to the server yet.');
  }

  if (activeTab === 'create') {
    socket.emit('room:create', { name });
  } else {
    const roomId = $('roomCode')
      .value
      .trim()
      .toUpperCase();

    if (!/^[A-Z0-9]{6}$/.test(roomId)) {
      return toast('Enter the 6-character room code.');
    }

    socket.emit('room:join', {
      name,
      roomId
    });
  }
});

// Switch between Create and Join tabs.
document.querySelectorAll('.tab').forEach(button => {
  button.addEventListener('click', () => {
    activeTab = button.dataset.tab;

    document.querySelectorAll('.tab').forEach(tab => {
      tab.classList.toggle(
        'active',
        tab === button
      );
    });

    $('joinCodeWrap').classList.toggle(
      'hidden',
      activeTab !== 'join'
    );

    $('roomSubmit').innerHTML =
      activeTab === 'create'
        ? 'Create a room <span>↗</span>'
        : 'Join room <span>↗</span>';
  });
});

// ==========================================
// WHATSAPP ROOM SHARING
// ==========================================

$('shareWhatsApp').addEventListener('click', () => {
  if (!state || !state.roomId) {
    return toast('Room information is not available.');
  }

  // Build invite URL using the current website address.
  const roomLink = new URL(
    window.location.pathname,
    window.location.origin
  );

  roomLink.searchParams.set('room', state.roomId);

  const message =
    `🎮 Join my UNO game!\n\n` +
    `🃏 Play here: ${roomLink.toString()}\n\n` +
    `🏠 Room Code: ${state.roomId}\n\n` +
    `Enter your name and join my room. Let's play!`;

  const whatsappUrl =
    `https://wa.me/?text=${encodeURIComponent(message)}`;

  window.open(
    whatsappUrl,
    '_blank',
    'noopener,noreferrer'
  );
});

// ==========================================
// COPY ROOM CODE
// ==========================================

$('copyCode').addEventListener('click', async () => {
  if (!state || !state.roomId) {
    return toast('Room information is not available.');
  }

  try {
    await navigator.clipboard.writeText(state.roomId);
    toast('Room code copied!');
  } catch {
    toast(`Share this code: ${state.roomId}`);
  }
});

// ==========================================
// LEAVE ROOM
// ==========================================

function leaveRoom() {
  socket.emit('room:leave');

  localStorage.removeItem('unoSession');

  savedSession = null;
  state = null;

  showView('lobby');
}

$('leaveRoom').addEventListener('click', leaveRoom);

$('gameLeave').addEventListener('click', () => {
  if (
    confirm('Leave this game? Your seat will be marked disconnected.')
  ) {
    leaveRoom();
  }
});

// ==========================================
// PLAY CARDS
// ==========================================

$('myHand').addEventListener('click', event => {
  const button = event.target.closest('[data-card-id]');

  if (!button || button.disabled) return;

  const card = state.myHand.find(
    c => c.id === button.dataset.cardId
  );

  if (!card) return;

  if (card.color === 'wild') {
    pendingWildCardId = card.id;

    $('colorModal').classList.remove('hidden');
  } else {
    socket.emit('card:play', {
      cardId: card.id
    });
  }
});

// ==========================================
// WILD CARD COLOR SELECTION
// ==========================================

document.querySelectorAll('.color-choice').forEach(button => {
  button.addEventListener('click', () => {
    if (pendingWildCardId) {
      socket.emit('card:play', {
        cardId: pendingWildCardId,
        chosenColor: button.dataset.color
      });
    }

    pendingWildCardId = null;

    $('colorModal').classList.add('hidden');
  });
});

// ==========================================
// GAME CONTROLS
// ==========================================

$('startGame').addEventListener('click', () => {
  socket.emit('game:start');
});

$('drawCard').addEventListener('click', () => {
  socket.emit('card:draw');
});

$('passTurn').addEventListener('click', () => {
  socket.emit('turn:pass');
});

$('callUno').addEventListener('click', () => {
  socket.emit('uno:call');
});

$('catchUno').addEventListener('click', () => {
  socket.emit('uno:catch');
});

$('backToRoom').addEventListener('click', () => {
  socket.emit('game:restart');
});

// ==========================================
// RECONNECT TO EXISTING SESSION
// ==========================================

// Reconnect after page refresh if a saved session exists.
// Shared invitation links intentionally clear the old session.
if (savedSession && socket.connected) {
  socket.emit('room:reconnect', savedSession);
}
