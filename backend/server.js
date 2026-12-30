
const express = require("express");
const http = require("http");
const cors = require("cors");
const crypto = require("crypto");
const { Server } = require("socket.io");

const app = express();

app.use(cors({
  origin: process.env.CLIENT_ORIGIN || "*"
}));

app.get("/", (req, res) => {
  res.json({ service: "UNO multiplayer server", status: "ok" });
});

app.get("/health", (req, res) => res.send("healthy"));

const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: process.env.CLIENT_ORIGIN || "*",
    methods: ["GET", "POST"]
  }
});

const rooms = new Map();
const COLORS = ["red", "yellow", "green", "blue"];
const ROOM_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MATCH_TARGET = 500;
const SHUFFLE_DURATION = 1800;

function generateRoomCode() {
  let code;

  do {
    code = Array.from({ length: 6 }, () =>
      ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)]
    ).join("");
  } while (rooms.has(code));

  return code;
}

function generateToken() {
  return crypto.randomBytes(18).toString("hex");
}

function createCard(color, value) {
  return { id: crypto.randomUUID(), color, value };
}

function shuffle(deck) {
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }

  return deck;
}

function createDeck(requiredCards = 108) {
  const deck = [];

  while (deck.length < requiredCards) {
    const pack = [];

    for (const color of COLORS) {
      pack.push(createCard(color, "0"));

      for (let number = 1; number <= 9; number++) {
        pack.push(createCard(color, String(number)));
        pack.push(createCard(color, String(number)));
      }

      for (const value of ["skip", "reverse", "draw2"]) {
        pack.push(createCard(color, value));
        pack.push(createCard(color, value));
      }
    }

    for (let i = 0; i < 4; i++) {
      pack.push(createCard("wild", "wild"));
      pack.push(createCard("wild", "wild4"));
    }

    deck.push(...pack);
  }

  return shuffle(deck);
}

function reshuffleIfNeeded(room) {
  if (room.deck.length > 0) return;
  if (room.discard.length <= 1) return;

  const top = room.discard.pop();
  room.deck = shuffle(room.discard.splice(0));
  room.discard = [top];
}

function drawCards(room, player, count) {
  for (let i = 0; i < count; i++) {
    reshuffleIfNeeded(room);

    if (!room.deck.length) break;

    player.hand.push(room.deck.pop());
  }
}

function topCard(room) {
  return room.discard[room.discard.length - 1];
}

function canPlay(card, room) {
  const top = topCard(room);

  return Boolean(
    top &&
    (
      card.color === "wild" ||
      card.color === room.currentColor ||
      card.value === top.value
    )
  );
}

// Clear the current UNO call window.
function clearUnoWindow(room) {
  room.unoPendingPlayerId = null;
}

// The next player's valid action closes the previous player's UNO window.
// If the previous player did not call UNO, mark them for one card on
// their next turn.
function expireUnoWindow(room) {
  const offender = room.players.find(
    player => player.id === room.unoPendingPlayerId
  );

  if (offender && offender.hand.length === 1) {
    offender.missedUnoPenalty = true;
  }

  clearUnoWindow(room);
}

// Move to the next player and apply any outstanding missed-UNO penalty.
// If the automatically drawn card is playable, that player keeps the turn.
// If it is not playable, their turn is skipped automatically.
function advanceTurn(room, steps = 1) {
  const count = room.players.length;

  if (!count) return;

  room.turn =
    (room.turn + room.direction * steps + count * 100) % count;

  room.hasDrawn = false;
  room.drawnCardId = null;
  room.drawnCardPlayable = false;

  let checked = 0;

  while (checked < count) {
    const player = room.players[room.turn];

    if (!player || !player.missedUnoPenalty) {
      break;
    }

    player.missedUnoPenalty = false;

    drawCards(room, player, 1);

    const drawn = player.hand[player.hand.length - 1];

    io.to(room.id).emit(
      "game:notice",
      `${player.name} missed UNO and automatically drew 1 card.`
    );

    io.to(room.id).emit("game:sound", {
      type: "draw"
    });

    if (!drawn) {
      // No card was available. Continue to the next player.
      room.turn =
        (room.turn + room.direction + count) % count;

      checked++;
      continue;
    }

    // If a +2 or +4 penalty is already active, the player still
    // has to resolve that penalty using the normal stacking rules.
    if (room.pendingDrawCount > 0) {
      break;
    }

    room.hasDrawn = true;
    room.drawnCardId = drawn.id;
    room.drawnCardPlayable = canPlay(drawn, room);

    if (room.drawnCardPlayable) {
      // The player can choose to play the automatically drawn card
      // or keep it, using the normal draw-card modal.
      break;
    }

    // The card is not playable. The player loses this turn.
    room.hasDrawn = false;
    room.drawnCardId = null;
    room.drawnCardPlayable = false;

    room.turn =
      (room.turn + room.direction + count) % count;

    checked++;
  }
}

function scoreCard(card) {
  if (["skip", "reverse", "draw2"].includes(card.value)) return 20;
  if (["wild", "wild4"].includes(card.value)) return 50;

  const number = Number(card.value);
  return Number.isFinite(number) ? number : 0;
}

function calculateRoundPoints(room, winner) {
  let points = 0;

  for (const player of room.players) {
    if (player.id === winner.id) continue;

    points += player.hand.reduce(
      (sum, card) => sum + scoreCard(card),
      0
    );
  }

  winner.score += points;

  return points;
}

function clearPendingPenalty(room) {
  room.pendingDrawType = null;
  room.pendingDrawCount = 0;
  room.pendingWinnerId = null;
}

function finishRound(room, winner) {
  room.roundWinner = winner.name;
  room.roundPoints = calculateRoundPoints(room, winner);

  room.roundsPlayed += 1;
  winner.roundsWon += 1;

  room.hasDrawn = false;
  room.drawnCardId = null;
  room.drawnCardPlayable = false;

  clearPendingPenalty(room);
  clearUnoWindow(room);

  if (room.matchMode === "points") {
    if (winner.score >= MATCH_TARGET) {
      room.status = "match-finished";
      room.matchWinner = winner.name;
    } else {
      room.status = "finished";
    }

    return;
  }

  if (room.roundsPlayed >= room.totalRounds) {
    const highestScore = Math.max(
      ...room.players.map(player => player.score)
    );

    const leaders = room.players.filter(
      player => player.score === highestScore
    );

    room.status = "match-finished";

    room.matchWinner = leaders.length === 1
      ? leaders[0].name
      : `Tie: ${leaders.map(player => player.name).join(" and ")}`;

    return;
  }

  room.status = "finished";
}

function publicState(room, recipient) {
  const current = room.players[room.turn];

  const finished =
    room.status === "finished" ||
    room.status === "match-finished";

  const unoPendingPlayer = room.players.find(
    player => player.id === room.unoPendingPlayerId
  );

  const data = {
    roomId: room.id,
    status: room.status,

    maxPlayers: room.maxPlayers,
    startingCards: room.startingCards,

    matchMode: room.matchMode,
    totalRounds: room.totalRounds,
    roundsPlayed: room.roundsPlayed,
    roundNumber: room.roundsPlayed + 1,

    direction: room.direction,
    currentColor: room.currentColor,
    topCard: topCard(room) || null,

    currentPlayerId: current?.id || null,

    roundWinner: room.roundWinner || null,
    matchWinner: room.matchWinner || null,
    roundPoints: room.roundPoints || 0,

    pendingDrawType: room.pendingDrawType,
    pendingDrawCount: room.pendingDrawCount,

    unoPendingPlayerId: room.unoPendingPlayerId,
    unoPendingPlayerName: unoPendingPlayer?.name || null,

    hasDrawn:
      room.hasDrawn &&
      current?.id === recipient.id,

    drawnCardId:
      room.drawnCardId &&
      current?.id === recipient.id
        ? room.drawnCardId
        : null,

    drawnCardPlayable:
      room.drawnCardPlayable &&
      current?.id === recipient.id,

    players: room.players.map((player, index) => ({
      id: player.id,
      name: player.name,
      cardCount: player.hand.length,
      score: player.score,
      roundsWon: player.roundsWon,
      isHost: player.id === room.hostId,
      isCurrent: index === room.turn,
      isYou: player.id === recipient.id
    })),

    hand: recipient.hand
  };

  data.leaderboard = room.players
    .map(player => ({
      id: player.id,
      name: player.name,
      score: player.score,
      roundsWon: player.roundsWon
    }))
    .sort((a, b) =>
      b.score - a.score ||
      b.roundsWon - a.roundsWon
    );

  if (finished) {
    data.finalHands = room.players.map(player => ({
      name: player.name,
      cards: player.hand
    }));
  }

  return data;
}

function emitRoom(room) {
  for (const player of room.players) {
    if (!player.socketId) continue;

    const client = io.sockets.sockets.get(player.socketId);

    if (client) {
      client.emit("game:state", publicState(room, player));
    }
  }
}

function sendError(socket, message) {
  socket.emit("game:error", message);
}

function findRoomForSocket(socket) {
  return [...rooms.values()].find(room =>
    room.players.some(player => player.socketId === socket.id)
  );
}

function findPlayer(room, socket) {
  return room.players.find(player => player.socketId === socket.id);
}

function requireHost(room, player) {
  if (!player || player.id !== room.hostId) {
    throw new Error("Only the host can do this.");
  }
}

function startRound(room) {
  room.status = "playing";

  room.roundWinner = null;
  room.matchWinner = null;
  room.roundPoints = 0;

  room.direction = 1;
  room.turn = Math.floor(Math.random() * room.players.length);

  room.hasDrawn = false;
  room.drawnCardId = null;
  room.drawnCardPlayable = false;

  clearPendingPenalty(room);
  clearUnoWindow(room);

  room.currentColor = null;
  room.discard = [];

  const needed = room.players.length * room.startingCards + 1;

  room.deck = createDeck(Math.max(108, needed + 20));

  room.players.forEach(player => {
    player.hand = [];
    player.missedUnoPenalty = false;
    drawCards(room, player, room.startingCards);
  });

  let first = room.deck.pop();

  while (first.color === "wild") {
    room.deck.unshift(first);
    first = room.deck.pop();
  }

  room.discard.push(first);
  room.currentColor = first.color;

  if (first.value === "skip") {
    advanceTurn(room);
  } else if (first.value === "reverse") {
    room.direction = -1;
  } else if (first.value === "draw2") {
    advanceTurn(room);
    drawCards(room, room.players[room.turn], 2);
    advanceTurn(room);
  }
}

function beginRoundWithShuffle(room) {
  room.status = "shuffling";

  room.unoPendingPlayerId = null;

  emitRoom(room);
  io.to(room.id).emit("game:shuffle");

  setTimeout(() => {
    if (!rooms.has(room.id)) return;
    if (room.status !== "shuffling") return;

    if (room.players.length < 2) {
      room.status = "waiting";
      emitRoom(room);
      return;
    }

    startRound(room);
    emitRoom(room);
  }, SHUFFLE_DURATION);
}

/*
  STACKING RULES

  +2 can only stack on +2.
  +4 can only stack on +4.
  +2 and +4 cannot be mixed.
*/

function playCard(room, player, cardId, chosenColor) {
  if (room.status !== "playing") {
    throw new Error("The game is not active.");
  }

  if (!player || room.players[room.turn] !== player) {
    throw new Error("It is not your turn.");
  }

  if (room.hasDrawn && cardId !== room.drawnCardId) {
    throw new Error(
      "After drawing, you can only play the card you just drew."
    );
  }

  const index = player.hand.findIndex(card => card.id === cardId);

  if (index < 0) {
    throw new Error("Card not found in your hand.");
  }

  const card = player.hand[index];
  const penaltyActive = room.pendingDrawCount > 0;

  if (penaltyActive) {
    if (card.value !== room.pendingDrawType) {
      throw new Error(
        room.pendingDrawType === "draw2"
          ? "You must stack another +2 or draw the accumulated cards."
          : "You must stack another +4 or draw the accumulated cards."
      );
    }
  } else {
    if (!canPlay(card, room)) {
      throw new Error("You cannot play that card.");
    }

    if (
      card.value === "wild4" &&
      player.hand.some(item =>
        item.id !== card.id &&
        item.color === room.currentColor
      )
    ) {
      throw new Error(
        "You cannot play Wild Draw Four while holding a card of the current color."
      );
    }
  }

  if (card.color === "wild" && !COLORS.includes(chosenColor)) {
    throw new Error("Choose a valid color.");
  }

  // A valid action by the next player closes the previous UNO window.
  expireUnoWindow(room);

  player.hand.splice(index, 1);
  room.discard.push(card);

  room.currentColor =
    card.color === "wild" ? chosenColor : card.color;

  room.hasDrawn = false;
  room.drawnCardId = null;
  room.drawnCardPlayable = false;

  // A player with one card must call UNO before the next player acts.
  if (player.hand.length === 1) {
    room.unoPendingPlayerId = player.id;
  }

  if (card.value === "draw2" || card.value === "wild4") {
    const penalty = card.value === "draw2" ? 2 : 4;

    if (room.pendingDrawCount > 0) {
      room.pendingDrawCount += penalty;
    } else {
      room.pendingDrawType = card.value;
      room.pendingDrawCount = penalty;
    }

    if (player.hand.length === 0 && !room.pendingWinnerId) {
      room.pendingWinnerId = player.id;
    }

    advanceTurn(room);
    return;
  }

  if (player.hand.length === 0) {
    finishRound(room, player);
    return;
  }

  switch (card.value) {
    case "skip":
      advanceTurn(room, 2);
      break;

    case "reverse":
      room.direction *= -1;
      advanceTurn(
        room,
        room.players.length === 2 ? 2 : 1
      );
      break;

    default:
      advanceTurn(room);
  }
}

function removePlayer(room, player) {
  if (!player) return;

  const oldIndex = room.players.indexOf(player);

  if (player.voiceEnabled) {
    io.to(room.id).emit("voice:peer-left", {
      playerId: player.id
    });
  }

  room.players = room.players.filter(
    item => item.id !== player.id
  );

  if (!room.players.length) {
    rooms.delete(room.id);
    return;
  }

  if (room.hostId === player.id) {
    room.hostId = room.players[0].id;
  }

  if (oldIndex < room.turn) {
    room.turn--;
  }

  if (room.turn >= room.players.length) {
    room.turn = 0;
  }

  if (room.pendingWinnerId === player.id) {
    room.pendingWinnerId = null;
  }

  if (room.unoPendingPlayerId === player.id) {
    clearUnoWindow(room);
  }

  room.hasDrawn = false;
  room.drawnCardId = null;
  room.drawnCardPlayable = false;

  if (room.players.length < 2 && room.status === "shuffling") {
    room.status = "waiting";
  }
}

io.on("connection", socket => {
  console.log("Player connected:", socket.id);

  // CREATE ROOM
  socket.on("room:create", ({ name } = {}) => {
    name = String(name || "").trim().slice(0, 18);

    if (!name) {
      return sendError(socket, "Enter your name.");
    }

    const id = generateRoomCode();

    const player = {
      id: generateToken(),
      socketId: socket.id,
      name,
      hand: [],
      score: 0,
      roundsWon: 0,
      isHost: true,
      voiceEnabled: false,
      missedUnoPenalty: false
    };

    const room = {
      id,
      hostId: player.id,
      players: [player],

      status: "waiting",

      maxPlayers: 6,
      startingCards: 7,

      matchMode: "points",
      totalRounds: 2,
      roundsPlayed: 0,

      deck: [],
      discard: [],

      turn: 0,
      direction: 1,
      currentColor: null,

      roundWinner: null,
      matchWinner: null,
      roundPoints: 0,

      hasDrawn: false,
      drawnCardId: null,
      drawnCardPlayable: false,

      pendingDrawType: null,
      pendingDrawCount: 0,
      pendingWinnerId: null,

      unoPendingPlayerId: null
    };

    rooms.set(id, room);
    socket.join(id);

    socket.emit("room:joined", {
      roomId: id,
      playerToken: player.id
    });

    emitRoom(room);
  });

  // JOIN ROOM
  socket.on("room:join", ({ roomId, name } = {}) => {
    roomId = String(roomId || "").trim().toUpperCase();
    name = String(name || "").trim().slice(0, 18);

    const room = rooms.get(roomId);

    if (!name) return sendError(socket, "Enter your name.");
    if (!room) return sendError(socket, "Room not found.");

    if (room.status !== "waiting") {
      return sendError(socket, "The game has already started.");
    }

    if (room.players.length >= room.maxPlayers) {
      return sendError(socket, "Room is full.");
    }

    if (room.players.some(player =>
      player.name.toLowerCase() === name.toLowerCase()
    )) {
      return sendError(socket, "Name already exists in this room.");
    }

    const player = {
      id: generateToken(),
      socketId: socket.id,
      name,
      hand: [],
      score: 0,
      roundsWon: 0,
      isHost: false,
      voiceEnabled: false,
      missedUnoPenalty: false
    };

    room.players.push(player);
    socket.join(roomId);

    socket.emit("room:joined", {
      roomId,
      playerToken: player.id
    });

    emitRoom(room);
  });

  // ROOM SETTINGS
  socket.on("room:settings", ({
    maxPlayers,
    startingCards,
    matchMode,
    totalRounds
  } = {}) => {
    const room = findRoomForSocket(socket);

    if (!room) {
      return sendError(socket, "You are not in a room.");
    }

    const player = findPlayer(room, socket);

    try {
      requireHost(room, player);

      if (room.status !== "waiting") {
        throw new Error("Settings can only be changed before the game starts.");
      }

      maxPlayers = Number(maxPlayers);
      startingCards = Number(startingCards);
      totalRounds = Number(totalRounds);

      if (!Number.isInteger(maxPlayers) || maxPlayers < 2 || maxPlayers > 10) {
        throw new Error("Maximum players must be between 2 and 10.");
      }

      if (!Number.isInteger(startingCards) || startingCards < 7 || startingCards > 20) {
        throw new Error("Starting cards must be between 7 and 20.");
      }

      if (maxPlayers < room.players.length) {
        throw new Error("Maximum players cannot be lower than the number already in the room.");
      }

      if (!["points", "rounds"].includes(matchMode)) {
        throw new Error("Choose a valid match format.");
      }

      if (![1, 2, 3, 5, 10].includes(totalRounds)) {
        throw new Error("Choose 1, 2, 3, 5 or 10 rounds.");
      }

      room.maxPlayers = maxPlayers;
      room.startingCards = startingCards;
      room.matchMode = matchMode;
      room.totalRounds = totalRounds;

      emitRoom(room);
    } catch (error) {
      sendError(socket, error.message);
    }
  });

  // RECONNECT
  socket.on("room:reconnect", ({ roomId, playerToken } = {}) => {
    const room = rooms.get(String(roomId || "").toUpperCase());

    const player = room?.players.find(
      item => item.id === playerToken
    );

    if (!player) {
      return sendError(socket, "Your saved session is unavailable. Join again.");
    }

    player.socketId = socket.id;
    socket.join(room.id);

    socket.emit("room:joined", {
      roomId: room.id,
      playerToken: player.id
    });

    emitRoom(room);
  });

  // START GAME
  socket.on("game:start", () => {
    const room = findRoomForSocket(socket);

    if (!room) return sendError(socket, "You are not in a room.");

    try {
      requireHost(room, findPlayer(room, socket));

      if (room.status !== "waiting") {
        throw new Error("Game already started.");
      }

      if (room.players.length < 2) {
        throw new Error("At least 2 players are required.");
      }

      if (room.players.length > room.maxPlayers) {
        throw new Error("Room has too many players.");
      }

      room.roundsPlayed = 0;

      room.players.forEach(player => {
        player.score = 0;
        player.roundsWon = 0;
        player.missedUnoPenalty = false;
      });

      beginRoundWithShuffle(room);
    } catch (error) {
      sendError(socket, error.message);
    }
  });

  // PLAY CARD
  socket.on("game:play", ({ cardId, color } = {}) => {
    const room = findRoomForSocket(socket);

    if (!room) return sendError(socket, "You are not in a room.");

    try {
      playCard(room, findPlayer(room, socket), cardId, color);
      emitRoom(room);
    } catch (error) {
      sendError(socket, error.message);
    }
  });

  // DRAW CARD
  socket.on("game:draw", () => {
    const room = findRoomForSocket(socket);

    if (!room || room.status !== "playing") {
      return sendError(socket, "Game is not active.");
    }

    const player = findPlayer(room, socket);

    if (room.players[room.turn] !== player) {
      return sendError(socket, "It is not your turn.");
    }

    if (room.pendingDrawCount > 0) {
      // This is a valid action, so close the previous UNO window.
      expireUnoWindow(room);

      const penalty = room.pendingDrawCount;
      const penaltyType = room.pendingDrawType;
      const winnerId = room.pendingWinnerId;

      drawCards(room, player, penalty);

      clearPendingPenalty(room);

      room.hasDrawn = false;
      room.drawnCardId = null;
      room.drawnCardPlayable = false;

      io.to(room.id).emit(
        "game:notice",
        `${player.name} drew ${penalty} cards for the +${penaltyType === "draw2" ? 2 : 4} penalty and lost their turn.`
      );

      io.to(room.id).emit("game:sound", { type: "draw" });

      const winner = room.players.find(
        item => item.id === winnerId
      );

      if (winner && winner.hand.length === 0) {
        finishRound(room, winner);
        emitRoom(room);
        return;
      }

      advanceTurn(room);
      emitRoom(room);
      return;
    }

    if (room.hasDrawn) {
      return sendError(socket, "You have already drawn a card this turn.");
    }

    // This is a valid normal draw. Close the previous UNO window.
    expireUnoWindow(room);

    drawCards(room, player, 1);

    if (!player.hand.length) {
      return sendError(socket, "No cards are available to draw.");
    }

    const drawn = player.hand[player.hand.length - 1];

    room.hasDrawn = true;
    room.drawnCardId = drawn.id;
    room.drawnCardPlayable = canPlay(drawn, room);

    io.to(room.id).emit("game:sound", { type: "draw" });

    if (!room.drawnCardPlayable) {
      advanceTurn(room);
    }

    emitRoom(room);
  });

  // KEEP DRAWN CARD
  socket.on("game:keep", () => {
    const room = findRoomForSocket(socket);

    if (!room || room.status !== "playing") {
      return sendError(socket, "Game is not active.");
    }

    const player = findPlayer(room, socket);

    if (room.players[room.turn] !== player) {
      return sendError(socket, "It is not your turn.");
    }

    if (room.pendingDrawCount > 0) {
      return sendError(socket, "You must draw the accumulated penalty or stack the matching card.");
    }

    if (!room.hasDrawn) {
      return sendError(socket, "Draw a card before keeping it.");
    }

    expireUnoWindow(room);
    advanceTurn(room);
    emitRoom(room);
  });

  // CALL UNO
  socket.on("game:uno", () => {
    const room = findRoomForSocket(socket);
    const player = room && findPlayer(room, socket);

    if (
      !player ||
      room.status !== "playing" ||
      player.hand.length !== 1 ||
      room.unoPendingPlayerId !== player.id
    ) {
      return sendError(socket, "You can call UNO only when you have one card and have not already called it.");
    }

    clearUnoWindow(room);

    io.to(room.id).emit(
      "game:notice",
      `${player.name} called UNO!`
    );

    io.to(room.id).emit("game:sound", { type: "uno" });

    emitRoom(room);
  });

  // CATCH A PLAYER WHO FORGOT UNO
  // The player is marked for one automatic card on their next turn.
  socket.on("game:catch-uno", () => {
    const room = findRoomForSocket(socket);

    if (!room || room.status !== "playing") {
      return sendError(socket, "Game is not active.");
    }

    const catcher = findPlayer(room, socket);

    if (!catcher) {
      return sendError(socket, "Player not found.");
    }

    const offender = room.players.find(
      player => player.id === room.unoPendingPlayerId
    );

    if (!offender) {
      return sendError(socket, "There is no player to catch right now.");
    }

    if (offender.id === catcher.id) {
      return sendError(socket, "You cannot catch yourself.");
    }

    offender.missedUnoPenalty = true;
    clearUnoWindow(room);

    io.to(room.id).emit(
      "game:notice",
      `${catcher.name} caught ${offender.name} forgetting UNO! ${offender.name} will automatically draw 1 card on their next turn.`
    );

    emitRoom(room);
  });

  // START NEXT ROUND
  socket.on("game:next-round", () => {
    const room = findRoomForSocket(socket);

    if (!room) return sendError(socket, "You are not in a room.");

    try {
      requireHost(room, findPlayer(room, socket));

      if (room.status !== "finished") {
        throw new Error("The match has already finished or the round is not complete.");
      }

      beginRoundWithShuffle(room);
    } catch (error) {
      sendError(socket, error.message);
    }
  });

  // VOICE CHAT: JOIN
  socket.on("voice:join", () => {
    const room = findRoomForSocket(socket);
    const player = room && findPlayer(room, socket);

    if (!room || !player) {
      return sendError(socket, "Join a game room before using voice chat.");
    }

    player.voiceEnabled = true;

    const peers = room.players
      .filter(item => item.id !== player.id && item.voiceEnabled)
      .map(item => ({ playerId: item.id }));

    socket.emit("voice:peers", peers);

    socket.to(room.id).emit("voice:peer-joined", {
      playerId: player.id
    });

    io.to(room.id).emit(
      "game:notice",
      `${player.name} joined voice chat.`
    );
  });

  // VOICE CHAT: LEAVE
  socket.on("voice:leave", () => {
    const room = findRoomForSocket(socket);
    const player = room && findPlayer(room, socket);

    if (!room || !player) return;

    player.voiceEnabled = false;

    socket.to(room.id).emit("voice:peer-left", {
      playerId: player.id
    });

    io.to(room.id).emit(
      "game:notice",
      `${player.name} left voice chat.`
    );
  });

  // VOICE CHAT: WEBRTC SIGNAL RELAY
  socket.on("voice:signal", ({ targetPlayerId, signal } = {}) => {
    const room = findRoomForSocket(socket);
    const sender = room && findPlayer(room, socket);

    if (!room || !sender || !sender.voiceEnabled) return;

    const target = room.players.find(
      player =>
        player.id === targetPlayerId &&
        player.voiceEnabled &&
        player.socketId
    );

    if (!target) return;

    const targetSocket = io.sockets.sockets.get(target.socketId);

    if (targetSocket) {
      targetSocket.emit("voice:signal", {
        fromPlayerId: sender.id,
        signal
      });
    }
  });

  // LEAVE ROOM
  socket.on("room:leave", () => {
    const room = findRoomForSocket(socket);
    if (!room) return;

    const player = findPlayer(room, socket);

    socket.leave(room.id);
    removePlayer(room, player);

    if (rooms.has(room.id)) {
      emitRoom(room);
    }
  });

  // DISCONNECT
  socket.on("disconnect", () => {
    for (const room of rooms.values()) {
      const player = findPlayer(room, socket);

      if (player) {
        if (player.voiceEnabled) {
          io.to(room.id).emit("voice:peer-left", {
            playerId: player.id
          });

          player.voiceEnabled = false;
        }

        player.socketId = null;

        io.to(room.id).emit(
          "game:notice",
          `${player.name} disconnected.`
        );
      }
    }

    console.log("Player disconnected:", socket.id);
  });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
  console.log(`UNO server listening on port ${PORT}`);
});
