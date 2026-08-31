package game

import (
	"math"
)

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
