package game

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
