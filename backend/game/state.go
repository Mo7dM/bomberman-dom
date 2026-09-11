package game

import (
	"fmt"
	"math"
	"math/rand"
)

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

// Phase reports the room's lifecycle state: "ready", "running", or "ended".
func (g *GameRoom) Phase() string {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.phase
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
