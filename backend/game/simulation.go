package game

import (
	"fmt"
	"math"
	"sort"
)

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
