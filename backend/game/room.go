package game

import (
	"fmt"
	"math"
	"math/rand"
	"sort"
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

// InputResult mirrors the {ok, error, bombPlaced} shape the JS engine
// returned from handleMessage, which Lobby used to decide whether to relay
// an error back to the client.
type InputResult struct {
	OK         bool
	Error      string
	BombPlaced bool
}

// ApplyInput applies a bitmask movement/bomb input, matching the client's
// only real input message shape (`{type:'input', seq, keys}`). The
// object-shaped `player_input` message the original JS also accepted was
// never sent by the real client (only the JS test suite used it) and is not
// ported here.
func (g *GameRoom) ApplyInput(playerID string, hasSeq bool, seq int64, keys int) InputResult {
	g.mu.Lock()

	player, ok := g.players[playerID]
	if !ok {
		g.mu.Unlock()
		return InputResult{Error: "unknown_player"}
	}
	if g.phase != "running" {
		g.mu.Unlock()
		return InputResult{Error: "game_not_running"}
	}
	if player.Eliminated || player.Disconnected {
		g.mu.Unlock()
		return InputResult{Error: "player_eliminated"}
	}
	if keys < 0 || keys > InputMask {
		g.mu.Unlock()
		return InputResult{Error: "invalid_input"}
	}
	if hasSeq {
		if seq < 0 {
			g.mu.Unlock()
			return InputResult{Error: "invalid_sequence"}
		}
		if player.HasInputSequence && seq <= player.LastInputSequence {
			g.mu.Unlock()
			return InputResult{Error: "stale_input"}
		}
		player.LastInputSequence = seq
		player.HasInputSequence = true
	}

	previousKeys := player.InputKeys
	player.InputKeys = keys
	player.Input = PlayerInputState{
		Left:  keys&InputLeft != 0,
		Right: keys&InputRight != 0,
		Up:    keys&InputUp != 0,
		Down:  keys&InputDown != 0,
	}

	bombRisingEdge := keys&InputBomb != 0 && previousKeys&InputBomb == 0
	bombPlaced := false
	if bombRisingEdge {
		bombPlaced = g.placeBombLocked(player)
	}
	pending := g.drainBroadcastsLocked()
	g.mu.Unlock()

	g.sendBroadcasts(pending)
	return InputResult{OK: true, BombPlaced: bombPlaced}
}

// PlaceBomb handles an explicit place-bomb message (used only when the
// client sends `{type:'place_bomb'}` directly, independent of the bitmask
// rising edge in ApplyInput).
func (g *GameRoom) PlaceBomb(playerID string) bool {
	g.mu.Lock()
	player, ok := g.players[playerID]
	if !ok {
		g.mu.Unlock()
		return false
	}
	placed := g.placeBombLocked(player)
	pending := g.drainBroadcastsLocked()
	g.mu.Unlock()

	g.sendBroadcasts(pending)
	return placed
}

// DisconnectPlayer marks a player permanently out of the match, mirroring
// the JS version's immediate elimination-on-disconnect behavior.
func (g *GameRoom) DisconnectPlayer(playerID string) bool {
	g.mu.Lock()
	player, ok := g.players[playerID]
	if !ok || player.Disconnected {
		g.mu.Unlock()
		return false
	}

	player.Disconnected = true
	player.Eliminated = true
	player.Alive = false
	player.Respawning = false
	player.Lives = 0
	g.clearPlayerInput(player)
	g.emitEventLocked("player_disconnected", map[string]interface{}{"playerId": playerID})
	g.checkGameOverLocked("disconnect")
	if g.phase == "running" {
		g.broadcastSnapshotLocked()
	}
	pending := g.drainBroadcastsLocked()
	g.mu.Unlock()

	g.sendBroadcasts(pending)
	return true
}

// Step advances the simulation to nowMs using a fixed timestep accumulator,
// broadcasting a snapshot whenever the configured snapshot rate is due, and
// always returns the current snapshot (matching JS's step()).
func (g *GameRoom) Step(nowMs float64) map[string]interface{} {
	g.mu.Lock()

	if g.phase != "running" || g.destroyed {
		snapshot := g.snapshotLocked()
		g.mu.Unlock()
		return snapshot
	}

	deltaMs := nowMs - g.lastWallTime
	if deltaMs > 0 {
		g.lastWallTime = nowMs
	}
	if deltaMs <= 0 {
		snapshot := g.snapshotLocked()
		g.mu.Unlock()
		return snapshot
	}

	g.accumulatorMs += deltaMs
	snapshotDue := false

	for g.accumulatorMs+1e-9 >= g.fixedStepMs && g.phase == "running" {
		g.accumulatorMs -= g.fixedStepMs
		g.simTime += g.fixedStepMs
		g.update(g.fixedStepMs / 1_000)
		if g.phase == "running" && g.simTime-g.lastSnapshotAt+1e-9 >= g.snapshotIntervalMs {
			intervals := math.Floor((g.simTime - g.lastSnapshotAt + 1e-9) / g.snapshotIntervalMs)
			g.lastSnapshotAt += intervals * g.snapshotIntervalMs
			snapshotDue = true
		}
	}

	if snapshotDue && g.phase == "running" {
		g.broadcastSnapshotLocked()
	}
	result := g.snapshotLocked()
	pending := g.drainBroadcastsLocked()
	g.mu.Unlock()

	g.sendBroadcasts(pending)
	return result
}

func (g *GameRoom) update(deltaSeconds float64) {
	g.removeExpiredExplosions()
	g.respawnPlayers()
	g.damagePlayersInActiveExplosions()
	if g.phase != "running" {
		return
	}

	g.movePlayers(deltaSeconds)
	g.collectPowerUps()
	g.refreshBombPassThrough()
	g.explodeDueBombs()
	g.damagePlayersInActiveExplosions()
	g.checkGameOverLocked("")
}

func (g *GameRoom) movePlayers(deltaSeconds float64) {
	for _, id := range g.playerOrder {
		player := g.players[id]
		if !player.Alive || player.Eliminated || player.Disconnected {
			continue
		}

		dx := boolToFloat(player.Input.Right) - boolToFloat(player.Input.Left)
		dy := boolToFloat(player.Input.Down) - boolToFloat(player.Input.Up)
		if dx == 0 && dy == 0 {
			continue
		}

		if dx != 0 && dy != 0 {
			diagonalScale := 1 / math.Sqrt(2)
			dx *= diagonalScale
			dy *= diagonalScale
		}

		if math.Abs(dx) >= math.Abs(dy) && dx != 0 {
			if dx > 0 {
				player.Facing = "right"
			} else {
				player.Facing = "left"
			}
		} else if dy != 0 {
			if dy > 0 {
				player.Facing = "down"
			} else {
				player.Facing = "up"
			}
		}

		totalX := dx * player.Speed * deltaSeconds
		totalY := dy * player.Speed * deltaSeconds
		steps := int(math.Max(1, math.Ceil(math.Max(math.Abs(totalX), math.Abs(totalY))/0.1)))
		stepX := totalX / float64(steps)
		stepY := totalY / float64(steps)

		for i := 0; i < steps; i++ {
			if stepX != 0 && g.canPlayerOccupy(player, player.X+stepX, player.Y) {
				player.X += stepX
			}
			if stepY != 0 && g.canPlayerOccupy(player, player.X, player.Y+stepY) {
				player.Y += stepY
			}
		}
	}
}

func boolToFloat(b bool) float64 {
	if b {
		return 1
	}
	return 0
}

func (g *GameRoom) canPlayerOccupy(player *Player, x, y float64) bool {
	radius := g.rules.PlayerRadius
	minX := int(math.Floor(x - radius + 0.5))
	maxX := int(math.Floor(x + radius + 0.5))
	minY := int(math.Floor(y - radius + 0.5))
	maxY := int(math.Floor(y + radius + 0.5))

	for tileY := minY; tileY <= maxY; tileY++ {
		for tileX := minX; tileX <= maxX; tileX++ {
			if !IsInsideMap(tileX, tileY) || g.gameMap.Tiles[tileY][tileX] != TileEmpty {
				return false
			}
		}
	}

	for _, bomb := range g.bombs {
		if _, passes := bomb.PassThroughPlayers[player.ID]; passes {
			continue
		}
		if g.playerOverlapsTileAt(x, y, float64(bomb.X), float64(bomb.Y)) {
			return false
		}
	}
	return true
}

func (g *GameRoom) playerOverlapsTileAt(playerX, playerY, tileX, tileY float64) bool {
	radius := g.rules.PlayerRadius
	return math.Abs(playerX-tileX) < 0.5+radius && math.Abs(playerY-tileY) < 0.5+radius
}

func (g *GameRoom) placeBombLocked(player *Player) bool {
	if player == nil || g.phase != "running" || !player.Alive || player.Eliminated || player.Disconnected {
		return false
	}

	activeBombs := 0
	for _, bomb := range g.bombs {
		if bomb.OwnerID == player.ID {
			activeBombs++
		}
	}
	if activeBombs >= player.BombCapacity {
		return false
	}

	x := int(math.Round(player.X))
	y := int(math.Round(player.Y))
	if !IsInsideMap(x, y) || g.gameMap.Tiles[y][x] != TileEmpty {
		return false
	}
	for _, bomb := range g.bombs {
		if bomb.X == x && bomb.Y == y {
			return false
		}
	}

	bomb := &Bomb{
		ID:                 fmt.Sprintf("bomb-%d", g.nextBombID),
		OwnerID:            player.ID,
		X:                  x,
		Y:                  y,
		Range:              player.FlameRange,
		PlacedAt:           g.simTime,
		ExplodeAt:          g.simTime + g.rules.BombFuseMs,
		PassThroughPlayers: make(map[string]struct{}),
	}
	g.nextBombID++

	for _, candidate := range g.players {
		if candidate.Alive && g.playerOverlapsTileAt(candidate.X, candidate.Y, float64(x), float64(y)) {
			bomb.PassThroughPlayers[candidate.ID] = struct{}{}
		}
	}
	g.bombs[bomb.ID] = bomb

	insideActiveFlame := false
	for _, explosion := range g.explosions {
		for _, cell := range explosion.Cells {
			if cell.X == x && cell.Y == y {
				insideActiveFlame = true
				break
			}
		}
		if insideActiveFlame {
			break
		}
	}
	if insideActiveFlame {
		bomb.ExplodeAt = g.simTime
	}

	g.emitEventLocked("bomb_placed", map[string]interface{}{"bomb": g.publicBomb(bomb)})
	return true
}

func (g *GameRoom) refreshBombPassThrough() {
	for _, bomb := range g.bombs {
		for playerID := range bomb.PassThroughPlayers {
			player, ok := g.players[playerID]
			if !ok || !player.Alive || !g.playerOverlapsTileAt(player.X, player.Y, float64(bomb.X), float64(bomb.Y)) {
				delete(bomb.PassThroughPlayers, playerID)
			}
		}
	}
}

func (g *GameRoom) explodeDueBombs() {
	type dueBomb struct {
		id        string
		explodeAt float64
	}
	var due []dueBomb
	for id, bomb := range g.bombs {
		if bomb.ExplodeAt <= g.simTime+1e-9 {
			due = append(due, dueBomb{id, bomb.ExplodeAt})
		}
	}
	if len(due) == 0 {
		return
	}
	sort.Slice(due, func(i, j int) bool {
		if due[i].explodeAt != due[j].explodeAt {
			return due[i].explodeAt < due[j].explodeAt
		}
		return due[i].id < due[j].id
	})

	queue := make([]string, len(due))
	queued := make(map[string]struct{}, len(due))
	for i, d := range due {
		queue[i] = d.id
		queued[d.id] = struct{}{}
	}

	var destroyedBlocks []Point

	for len(queue) > 0 {
		bombID := queue[0]
		queue = queue[1:]
		bomb, ok := g.bombs[bombID]
		if !ok {
			continue
		}
		delete(g.bombs, bombID)

		cells := g.calculateExplosionCells(bomb, &destroyedBlocks)
		for _, cell := range cells {
			key := tileKeyString(cell.X, cell.Y)
			if existing, ok := g.powerUps[key]; ok {
				delete(g.powerUps, key)
				g.emitEventLocked("powerup_destroyed", map[string]interface{}{"powerUpId": existing.ID})
			}
			for candidateID, candidate := range g.bombs {
				if candidate.X == cell.X && candidate.Y == cell.Y {
					if _, already := queued[candidateID]; !already {
						queued[candidateID] = struct{}{}
						queue = append(queue, candidateID)
					}
				}
			}
		}

		explosion := &Explosion{
			ID:        fmt.Sprintf("explosion-%d", g.nextExplosionID),
			OwnerID:   bomb.OwnerID,
			Cells:     cells,
			StartedAt: g.simTime,
			ExpiresAt: g.simTime + g.rules.ExplosionDurationMs,
		}
		g.nextExplosionID++
		g.explosions[explosion.ID] = explosion
		g.emitEventLocked("bomb_exploded", map[string]interface{}{
			"bombId":    bomb.ID,
			"ownerId":   bomb.OwnerID,
			"explosion": g.publicExplosion(explosion),
		})
	}

	for _, block := range destroyedBlocks {
		g.maybeSpawnPowerUp(block.X, block.Y)
	}
}

func (g *GameRoom) calculateExplosionCells(bomb *Bomb, destroyedBlocks *[]Point) []Point {
	cells := []Point{{X: bomb.X, Y: bomb.Y}}
	for _, direction := range Directions {
		for distance := 1; distance <= bomb.Range; distance++ {
			x := bomb.X + direction.X*distance
			y := bomb.Y + direction.Y*distance
			if !IsInsideMap(x, y) || g.gameMap.Tiles[y][x] == TileWall {
				break
			}

			cells = append(cells, Point{X: x, Y: y})
			if g.gameMap.Tiles[y][x] == TileBlock {
				g.gameMap.Tiles[y][x] = TileEmpty
				g.mapRevision++
				*destroyedBlocks = append(*destroyedBlocks, Point{X: x, Y: y})
				g.emitEventLocked("block_destroyed", map[string]interface{}{
					"x": x, "y": y, "mapRevision": g.mapRevision,
				})
				break
			}
		}
	}
	return cells
}

func (g *GameRoom) maybeSpawnPowerUp(x, y int) {
	types := []PowerUpType{PowerUpBomb, PowerUpFlame, PowerUpSpeed}
	var chosenType PowerUpType
	if len(g.guaranteedPowerUps) > 0 {
		chosenType = g.guaranteedPowerUps[0]
		g.guaranteedPowerUps = g.guaranteedPowerUps[1:]
	} else if unitRandom(g.random) >= g.rules.PowerUpDropChance {
		return
	} else {
		chosenType = types[int(unitRandom(g.random)*float64(len(types)))]
	}

	powerUp := &PowerUp{
		ID:   fmt.Sprintf("powerup-%d", g.nextPowerUpID),
		Type: chosenType,
		X:    x,
		Y:    y,
	}
	g.nextPowerUpID++
	g.powerUps[tileKeyString(x, y)] = powerUp
	g.emitEventLocked("powerup_spawned", map[string]interface{}{"powerUp": publicPowerUp(powerUp)})
}

func (g *GameRoom) collectPowerUps() {
	for _, id := range g.playerOrder {
		player := g.players[id]
		if !player.Alive || player.Eliminated || player.Disconnected {
			continue
		}
		for key, powerUp := range g.powerUps {
			distance := math.Hypot(player.X-float64(powerUp.X), player.Y-float64(powerUp.Y))
			if distance > g.rules.PlayerRadius+g.rules.PowerUpRadius {
				continue
			}

			delete(g.powerUps, key)
			switch powerUp.Type {
			case PowerUpBomb:
				player.BombCapacity = minInt(g.rules.MaxBombCapacity, player.BombCapacity+1)
			case PowerUpFlame:
				player.FlameRange = minInt(g.rules.MaxFlameRange, player.FlameRange+1)
			case PowerUpSpeed:
				player.Speed = math.Min(g.rules.MaxSpeed, player.Speed+g.rules.SpeedIncrease)
			}
			g.emitEventLocked("powerup_collected", map[string]interface{}{
				"playerId": player.ID,
				"powerUp":  publicPowerUp(powerUp),
			})
		}
	}
}

func (g *GameRoom) removeExpiredExplosions() {
	for id, explosion := range g.explosions {
		if explosion.ExpiresAt <= g.simTime+1e-9 {
			delete(g.explosions, id)
		}
	}
}

func (g *GameRoom) damagePlayersInActiveExplosions() {
	if len(g.explosions) == 0 {
		return
	}
	for _, id := range g.playerOrder {
		player := g.players[id]
		if !player.Alive || player.Eliminated || player.Disconnected || player.InvulnerableUntil > g.simTime {
			continue
		}

		hit := false
		for _, explosion := range g.explosions {
			for _, cell := range explosion.Cells {
				if g.playerOverlapsTileAt(player.X, player.Y, float64(cell.X), float64(cell.Y)) {
					hit = true
					break
				}
			}
			if hit {
				break
			}
		}
		if hit {
			g.damagePlayer(player)
		}
	}
}

func (g *GameRoom) damagePlayer(player *Player) {
	player.Lives = maxInt(0, player.Lives-1)
	player.Alive = false
	g.clearPlayerInput(player)

	if player.Lives == 0 {
		player.Eliminated = true
		player.Respawning = false
		g.emitEventLocked("player_eliminated", map[string]interface{}{"playerId": player.ID})
	} else {
		player.Respawning = true
		player.RespawnAt = g.simTime + g.rules.RespawnDelayMs
		player.X = float64(player.Spawn.X)
		player.Y = float64(player.Spawn.Y)
		g.emitEventLocked("player_hit", map[string]interface{}{
			"playerId":    player.ID,
			"lives":       player.Lives,
			"respawnInMs": g.rules.RespawnDelayMs,
		})
	}
}

func (g *GameRoom) respawnPlayers() {
	for _, id := range g.playerOrder {
		player := g.players[id]
		if !player.Respawning || player.RespawnAt > g.simTime+1e-9 {
			continue
		}
		player.Respawning = false
		player.Alive = true
		player.X = float64(player.Spawn.X)
		player.Y = float64(player.Spawn.Y)
		player.InvulnerableUntil = g.simTime + g.rules.InvulnerabilityMs
		for _, bomb := range g.bombs {
			if g.playerOverlapsTileAt(player.X, player.Y, float64(bomb.X), float64(bomb.Y)) {
				bomb.PassThroughPlayers[player.ID] = struct{}{}
			}
		}
		g.emitEventLocked("player_respawned", map[string]interface{}{
			"playerId":          player.ID,
			"invulnerableForMs": g.rules.InvulnerabilityMs,
		})
	}
}

func (g *GameRoom) clearPlayerInput(player *Player) {
	player.Input = PlayerInputState{}
	player.InputKeys = 0
}

func (g *GameRoom) checkGameOverLocked(reason string) bool {
	if g.phase != "running" {
		return false
	}
	var contenders []*Player
	for _, id := range g.playerOrder {
		player := g.players[id]
		if !player.Eliminated && !player.Disconnected {
			contenders = append(contenders, player)
		}
	}
	if len(contenders) > 1 {
		return false
	}

	g.phase = "ended"
	if len(contenders) == 1 {
		g.winnerID = contenders[0].ID
	}
	if len(contenders) == 0 {
		g.gameOverReason = "draw"
	} else if reason != "" {
		g.gameOverReason = reason
	} else {
		g.gameOverReason = "last_player"
	}
	for _, id := range g.playerOrder {
		g.clearPlayerInput(g.players[id])
	}
	g.stopTicker()

	var winner map[string]interface{}
	if len(contenders) == 1 {
		winner = map[string]interface{}{"id": contenders[0].ID, "nickname": contenders[0].Nickname}
	}

	g.broadcastSnapshotLocked()
	gameOver := map[string]interface{}{
		"type":       "game_over",
		"serverTime": g.simTime,
		"winnerId":   nullableString(g.winnerID),
		"winner":     winner,
		"reason":     g.gameOverReason,
		"players":    g.publicPlayers(),
		"state":      g.snapshotLocked(),
	}
	g.pendingBroadcasts = append(g.pendingBroadcasts, gameOver)
	return true
}

func nullableString(s string) interface{} {
	if s == "" {
		return nil
	}
	return s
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

func (g *GameRoom) initialStateLocked() map[string]interface{} {
	spawns := make([]map[string]interface{}, len(SpawnPositions))
	for i, spawn := range SpawnPositions {
		spawns[i] = map[string]interface{}{"x": spawn.X, "y": spawn.Y}
	}

	return map[string]interface{}{
		"type":            "game_init",
		"protocolVersion": 1,
		"phase":           g.phase,
		"serverTime":      g.simTime,
		"map":             PublicMap(g.gameMap, g.mapRevision),
		"spawns":          spawns,
		"rules": map[string]interface{}{
			"tickRate":            g.rules.TickRate,
			"snapshotRate":        g.rules.SnapshotRate,
			"initialLives":        g.rules.InitialLives,
			"bombFuseMs":          g.rules.BombFuseMs,
			"explosionDurationMs": g.rules.ExplosionDurationMs,
			"respawnDelayMs":      g.rules.RespawnDelayMs,
			"invulnerabilityMs":   g.rules.InvulnerabilityMs,
			"inputBits": map[string]interface{}{
				"LEFT": InputLeft, "RIGHT": InputRight, "UP": InputUp, "DOWN": InputDown, "BOMB": InputBomb,
			},
		},
		"players":    g.publicPlayers(),
		"bombs":      []interface{}{},
		"powerUps":   []interface{}{},
		"explosions": []interface{}{},
	}
}

func (g *GameRoom) snapshotLocked() map[string]interface{} {
	elapsedMs := 0.0
	if g.started {
		elapsedMs = math.Max(0, g.simTime-g.startedAt)
	}

	bombs := make([]map[string]interface{}, 0, len(g.bombs))
	for _, bomb := range g.bombs {
		bombs = append(bombs, g.publicBomb(bomb))
	}
	powerUps := make([]map[string]interface{}, 0, len(g.powerUps))
	for _, powerUp := range g.powerUps {
		powerUps = append(powerUps, publicPowerUp(powerUp))
	}
	explosions := make([]map[string]interface{}, 0, len(g.explosions))
	for _, explosion := range g.explosions {
		explosions = append(explosions, g.publicExplosion(explosion))
	}

	return map[string]interface{}{
		"type":       "game_state",
		"sequence":   g.snapshotSequence,
		"phase":      g.phase,
		"serverTime": g.simTime,
		"elapsedMs":  elapsedMs,
		"map":        PublicMap(g.gameMap, g.mapRevision),
		"players":    g.publicPlayers(),
		"bombs":      bombs,
		"powerUps":   powerUps,
		"explosions": explosions,
		"winnerId":   nullableString(g.winnerID),
		"reason":     nullableString(g.gameOverReason),
	}
}

// Snapshot returns the current wire-format game state without advancing
// simulation time.
func (g *GameRoom) Snapshot() map[string]interface{} {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.snapshotLocked()
}

func (g *GameRoom) publicPlayers() []map[string]interface{} {
	result := make([]map[string]interface{}, 0, len(g.playerOrder))
	for _, id := range g.playerOrder {
		player := g.players[id]
		activeBombs := 0
		for _, bomb := range g.bombs {
			if bomb.OwnerID == player.ID {
				activeBombs++
			}
		}
		result = append(result, map[string]interface{}{
			"id":           player.ID,
			"nickname":     player.Nickname,
			"slot":         player.Slot,
			"spawn":        map[string]interface{}{"x": player.Spawn.X, "y": player.Spawn.Y},
			"x":            player.X,
			"y":            player.Y,
			"facing":       player.Facing,
			"lives":        player.Lives,
			"alive":        player.Alive,
			"respawning":   player.Respawning,
			"eliminated":   player.Eliminated,
			"disconnected": player.Disconnected,
			"invulnerable": player.Alive && player.InvulnerableUntil > g.simTime,
			"bombCapacity": player.BombCapacity,
			"maxBombs":     player.BombCapacity,
			"activeBombs":  activeBombs,
			"flameRange":   player.FlameRange,
			"bombRange":    player.FlameRange,
			"speed":        player.Speed,
		})
	}
	return result
}

func (g *GameRoom) publicBomb(bomb *Bomb) map[string]interface{} {
	return map[string]interface{}{
		"id":              bomb.ID,
		"ownerId":         bomb.OwnerID,
		"x":               bomb.X,
		"y":               bomb.Y,
		"range":           bomb.Range,
		"placedAt":        bomb.PlacedAt,
		"explodeAt":       bomb.ExplodeAt,
		"fuseRemainingMs": math.Max(0, bomb.ExplodeAt-g.simTime),
	}
}

func (g *GameRoom) publicExplosion(explosion *Explosion) map[string]interface{} {
	cells := make([]map[string]interface{}, len(explosion.Cells))
	for i, cell := range explosion.Cells {
		cells[i] = map[string]interface{}{"x": cell.X, "y": cell.Y}
	}
	return map[string]interface{}{
		"id":          explosion.ID,
		"ownerId":     explosion.OwnerID,
		"cells":       cells,
		"startedAt":   explosion.StartedAt,
		"expiresAt":   explosion.ExpiresAt,
		"remainingMs": math.Max(0, explosion.ExpiresAt-g.simTime),
	}
}

func publicPowerUp(powerUp *PowerUp) map[string]interface{} {
	return map[string]interface{}{"id": powerUp.ID, "type": string(powerUp.Type), "x": powerUp.X, "y": powerUp.Y}
}

func (g *GameRoom) emitEventLocked(event string, details map[string]interface{}) {
	message := map[string]interface{}{
		"type":       "game_event",
		"event":      event,
		"serverTime": g.simTime,
	}
	for k, v := range details {
		message[k] = v
	}
	g.pendingBroadcasts = append(g.pendingBroadcasts, message)
}

func tileKeyString(x, y int) string {
	return fmt.Sprintf("%d,%d", x, y)
}

func unitRandom(random *rand.Rand) float64 {
	value := random.Float64()
	if value > 0.9999999999999999 {
		return 0.9999999999999999
	}
	return value
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}

func maxInt(a, b int) int {
	if a > b {
		return a
	}
	return b
}
