package game

import (
	"fmt"
	"math"
	"math/rand"
	"sync"
	"time"
)

type PlayerInputState struct {
	Left, Right, Up, Down bool
}

type Player struct {
	ID       string
	Nickname string
	Slot     int
	Spawn    Point

	X, Y   float64
	Facing string

	Lives             int
	Alive             bool
	Respawning        bool
	Eliminated        bool
	Disconnected      bool
	RespawnAt         float64 // valid only while Respawning
	InvulnerableUntil float64

	BombCapacity int
	FlameRange   int
	Speed        float64

	Input             PlayerInputState
	InputKeys         int
	LastInputSequence int64
	HasInputSequence  bool
}

type Bomb struct {
	ID                 string
	OwnerID            string
	X, Y               int
	Range              int
	PlacedAt           float64
	ExplodeAt          float64
	PassThroughPlayers map[string]struct{}
}

type Explosion struct {
	ID        string
	OwnerID   string
	Cells     []Point
	StartedAt float64
	ExpiresAt float64
}

type PowerUp struct {
	ID   string
	Type PowerUpType
	X, Y int
}

type PlayerInfo struct {
	ID       string
	Nickname string
}

// BroadcastFunc sends one already-JSON-shaped message to every player in the
// room. GameRoom never touches the network directly — Lobby supplies this.
type BroadcastFunc func(message map[string]interface{})

type GameRoomOptions struct {
	Players   []PlayerInfo
	Broadcast BroadcastFunc
	Now       func() float64 // milliseconds; defaults to wall-clock time
	Random    *rand.Rand
	Rules     *Rules
	Map       [][]int // pre-supplied map (tests); generated if nil
	AutoStart bool
	AutoTick  bool // spawn a goroutine calling Step() at Rules.TickRate
}

type GameRoom struct {
	mu sync.Mutex

	rules     Rules
	random    *rand.Rand
	now       func() float64
	broadcast BroadcastFunc
	autoTick  bool

	gameMap     *Map
	mapRevision int

	phase          string // "ready" | "running" | "ended"
	winnerID       string
	gameOverReason string
	destroyed      bool

	simTime            float64
	started            bool
	startedAt          float64
	lastWallTime       float64
	accumulatorMs      float64
	fixedStepMs        float64
	snapshotIntervalMs float64
	lastSnapshotAt     float64
	snapshotSequence   int

	players     map[string]*Player
	playerOrder []string

	bombs      map[string]*Bomb
	powerUps   map[string]*PowerUp // keyed by "x,y"
	explosions map[string]*Explosion

	nextBombID         int
	nextPowerUpID      int
	nextExplosionID    int
	guaranteedPowerUps []PowerUpType

	ticker     *time.Ticker
	tickerStop chan struct{}

	// pendingBroadcasts collects messages queued by *Locked helpers
	// (emitEventLocked, broadcastSnapshotLocked, checkGameOverLocked) while
	// mu is held. Every public entry point must drain and send these via
	// drainBroadcastsLocked() only after unlocking — g.broadcast is a
	// caller-supplied callback and must never run while mu is held.
	pendingBroadcasts []map[string]interface{}
}

// drainBroadcastsLocked returns and clears the queued broadcast messages.
// Must be called with mu held; the caller must unlock before sending them.
func (g *GameRoom) drainBroadcastsLocked() []map[string]interface{} {
	pending := g.pendingBroadcasts
	g.pendingBroadcasts = nil
	return pending
}

func (g *GameRoom) sendBroadcasts(messages []map[string]interface{}) {
	for _, message := range messages {
		g.broadcast(message)
	}
}

// broadcastSnapshotLocked queues the current snapshot for delivery, matching
// the JS engine's broadcastSnapshot() (bump sequence, then send).
func (g *GameRoom) broadcastSnapshotLocked() {
	g.snapshotSequence++
	g.pendingBroadcasts = append(g.pendingBroadcasts, g.snapshotLocked())
}

func nowMillis() float64 { return float64(time.Now().UnixNano()) / 1e6 }

func NewGameRoom(options GameRoomOptions) (*GameRoom, error) {
	if len(options.Players) < MinGamePlayers || len(options.Players) > MaxGamePlayers {
		return nil, fmt.Errorf("GameRoom requires %d to %d players", MinGamePlayers, MaxGamePlayers)
	}

	seen := make(map[string]struct{}, len(options.Players))
	for _, p := range options.Players {
		id := p.ID
		if id == "" {
			return nil, fmt.Errorf("every game player needs a unique string id")
		}
		if _, dup := seen[id]; dup {
			return nil, fmt.Errorf("every game player needs a unique string id")
		}
		seen[id] = struct{}{}
	}

	rules := DefaultRules
	if options.Rules != nil {
		rules = *options.Rules
	}

	random := options.Random
	if random == nil {
		random = rand.New(rand.NewSource(time.Now().UnixNano()))
	}

	now := options.Now
	if now == nil {
		now = nowMillis
	}

	broadcast := options.Broadcast
	if broadcast == nil {
		broadcast = func(map[string]interface{}) {}
	}

	var gameMap *Map
	if options.Map != nil {
		var err error
		gameMap, err = CloneAndValidateMap(options.Map)
		if err != nil {
			return nil, err
		}
	} else {
		gameMap = CreateMap(random, rules.BlockDensity)
	}

	simTime := now()

	room := &GameRoom{
		rules:              rules,
		random:             random,
		now:                now,
		broadcast:          broadcast,
		autoTick:           options.AutoTick,
		gameMap:            gameMap,
		mapRevision:        0,
		phase:              "ready",
		simTime:            simTime,
		lastWallTime:       simTime,
		fixedStepMs:        1_000 / rules.TickRate,
		snapshotIntervalMs: 1_000 / rules.SnapshotRate,
		lastSnapshotAt:     simTime,
		players:            make(map[string]*Player, len(options.Players)),
		playerOrder:        make([]string, 0, len(options.Players)),
		bombs:              make(map[string]*Bomb),
		powerUps:           make(map[string]*PowerUp),
		explosions:         make(map[string]*Explosion),
		nextBombID:         1,
		nextPowerUpID:      1,
		nextExplosionID:    1,
		guaranteedPowerUps: []PowerUpType{PowerUpBomb, PowerUpFlame, PowerUpSpeed},
	}

	for slot, info := range options.Players {
		nickname := info.Nickname
		if nickname == "" {
			nickname = fmt.Sprintf("Player %d", slot+1)
		} else if len(nickname) > 16 {
			nickname = nickname[:16]
		}
		spawn := SpawnPositions[slot]
		room.players[info.ID] = &Player{
			ID:                info.ID,
			Nickname:          nickname,
			Slot:              slot,
			Spawn:             spawn,
			X:                 float64(spawn.X),
			Y:                 float64(spawn.Y),
			Facing:            "down",
			Lives:             rules.InitialLives,
			Alive:             true,
			InvulnerableUntil: simTime,
			BombCapacity:      rules.InitialBombCapacity,
			FlameRange:        rules.InitialFlameRange,
			Speed:             math.Min(rules.InitialSpeed, rules.MaxSpeed),
			LastInputSequence: -1,
		}
		room.playerOrder = append(room.playerOrder, info.ID)
	}

	if options.AutoStart {
		room.Start()
	}

	return room, nil
}

// Start transitions the room from "ready" to "running", broadcasts the
// initial state, and — unless disabled for deterministic tests — begins the
// fixed-timestep tick loop on its own goroutine.
func (g *GameRoom) Start() bool {
	g.mu.Lock()
	if g.destroyed || g.phase != "ready" {
		g.mu.Unlock()
		return false
	}

	current := g.now()
	g.simTime = current
	g.startedAt = current
	g.started = true
	g.lastWallTime = current
	g.lastSnapshotAt = current
	g.phase = "running"
	initial := g.initialStateLocked()
	g.mu.Unlock()

	g.broadcast(initial)

	if g.autoTick {
		ticker := time.NewTicker(time.Duration(g.fixedStepMs * float64(time.Millisecond)))
		stop := make(chan struct{})
		g.ticker = ticker
		g.tickerStop = stop
		go g.tickLoop(ticker, stop)
	}
	return true
}

// tickLoop takes its channels as parameters rather than reading g.ticker /
// g.tickerStop on every iteration: stopTicker() closes and nils those
// fields under g.mu from another goroutine, and re-reading the struct
// fields directly here (unsynchronized) would race with that write.
func (g *GameRoom) tickLoop(ticker *time.Ticker, stop chan struct{}) {
	for {
		select {
		case <-ticker.C:
			g.Step(g.now())
		case <-stop:
			ticker.Stop()
			return
		}
	}
}

func (g *GameRoom) stopTicker() {
	if g.tickerStop != nil {
		close(g.tickerStop)
		g.tickerStop = nil
	}
}

// Destroy stops the tick loop and clears every player's input. Safe to call
// more than once.
func (g *GameRoom) Destroy() {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.destroyed {
		return
	}
	g.destroyed = true
	g.stopTicker()
	for _, id := range g.playerOrder {
		g.clearPlayerInput(g.players[id])
	}
}
