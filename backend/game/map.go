// Package game is the authoritative Bomberman simulation: map generation,
// the fixed-timestep GameRoom, bombs, explosions, power-ups, and elimination.
package game

import (
	"fmt"
	"math/rand"
)

const (
	MapWidth       = 15
	MapHeight      = 13
	MinGamePlayers = 2
	MaxGamePlayers = 4
)

// Tile values, matching the wire format sent to the client.
const (
	TileEmpty = 0
	TileWall  = 1
	TileBlock = 2
)

type PowerUpType string

const (
	PowerUpBomb  PowerUpType = "bomb"
	PowerUpFlame PowerUpType = "flame"
	PowerUpSpeed PowerUpType = "speed"
)

// Input bit flags, matching the client's bitmask input protocol.
const (
	InputLeft  = 1
	InputRight = 2
	InputUp    = 4
	InputDown  = 8
	InputBomb  = 16
)

const InputMask = InputLeft | InputRight | InputUp | InputDown | InputBomb

type Point struct {
	X int `json:"x"`
	Y int `json:"y"`
}

// SpawnPositions are the four fixed starting corners, indexed by player slot.
var SpawnPositions = [MaxGamePlayers]Point{
	{X: 1, Y: 1},
	{X: MapWidth - 2, Y: MapHeight - 2},
	{X: MapWidth - 2, Y: 1},
	{X: 1, Y: MapHeight - 2},
}

// Direction vectors used to trace explosion cells outward from a bomb.
var Directions = [4]Point{
	{X: 1, Y: 0},
	{X: -1, Y: 0},
	{X: 0, Y: 1},
	{X: 0, Y: -1},
}

// safeSpawnTiles are guaranteed empty so every player can survive placing a
// bomb from their own spawn corner.
var safeSpawnTiles = buildSafeSpawnTiles()

func buildSafeSpawnTiles() map[[2]int]struct{} {
	w, h := MapWidth, MapHeight
	coords := [][2]int{
		{1, 1}, {2, 1}, {1, 2}, {3, 1}, {3, 2}, {1, 3}, {2, 3},
		{w - 2, h - 2},
		{w - 3, h - 2},
		{w - 2, h - 3},
		{w - 4, h - 2}, {w - 4, h - 3},
		{w - 2, h - 4}, {w - 3, h - 4},
		{w - 2, 1}, {w - 3, 1}, {w - 2, 2},
		{w - 4, 1}, {w - 4, 2}, {w - 2, 3}, {w - 3, 3},
		{1, h - 2}, {2, h - 2}, {1, h - 3},
		{3, h - 2}, {3, h - 3}, {1, h - 4}, {2, h - 4},
	}
	set := make(map[[2]int]struct{}, len(coords))
	for _, c := range coords {
		set[c] = struct{}{}
	}
	return set
}

func IsInsideMap(x, y int) bool {
	return x >= 0 && x < MapWidth && y >= 0 && y < MapHeight
}

func IsPermanentWall(x, y int) bool {
	return x == 0 || y == 0 || x == MapWidth-1 || y == MapHeight-1 ||
		(x%2 == 0 && y%2 == 0)
}

func IsSafeSpawnTile(x, y int) bool {
	_, ok := safeSpawnTiles[[2]int{x, y}]
	return ok
}

// Map is the authoritative tile grid, indexed [y][x] like the JS version.
type Map struct {
	Width  int
	Height int
	Tiles  [][]int
}

// CreateMap generates a fresh map: permanent walls on the border and every
// even (x, y), guaranteed-empty safe spawn tiles, and randomly placed
// destructible blocks everywhere else at blockDensity probability.
func CreateMap(random *rand.Rand, blockDensity float64) *Map {
	if blockDensity < 0 {
		blockDensity = 0
	} else if blockDensity > 1 {
		blockDensity = 1
	}

	tiles := make([][]int, MapHeight)
	for y := 0; y < MapHeight; y++ {
		row := make([]int, MapWidth)
		for x := 0; x < MapWidth; x++ {
			switch {
			case IsPermanentWall(x, y):
				row[x] = TileWall
			case IsSafeSpawnTile(x, y):
				row[x] = TileEmpty
			case random.Float64() < blockDensity:
				row[x] = TileBlock
			default:
				row[x] = TileEmpty
			}
		}
		tiles[y] = row
	}

	return &Map{Width: MapWidth, Height: MapHeight, Tiles: tiles}
}

// CloneAndValidateMap deep-copies tiles after checking dimensions and that
// every permanent-wall / safe-spawn tile has the required value.
func CloneAndValidateMap(tiles [][]int) (*Map, error) {
	if len(tiles) != MapHeight {
		return nil, fmt.Errorf("game map must contain %d rows", MapHeight)
	}

	clone := make([][]int, MapHeight)
	for y, row := range tiles {
		if len(row) != MapWidth {
			return nil, fmt.Errorf("game map row %d must contain %d tiles", y, MapWidth)
		}
		clonedRow := make([]int, MapWidth)
		for x, tile := range row {
			if tile != TileEmpty && tile != TileWall && tile != TileBlock {
				return nil, fmt.Errorf("invalid tile value at %d,%d", x, y)
			}
			if IsPermanentWall(x, y) && tile != TileWall {
				return nil, fmt.Errorf("required wall is missing at %d,%d", x, y)
			}
			if IsSafeSpawnTile(x, y) && tile != TileEmpty {
				return nil, fmt.Errorf("spawn safety tile %d,%d must be empty", x, y)
			}
			clonedRow[x] = tile
		}
		clone[y] = clonedRow
	}

	return &Map{Width: MapWidth, Height: MapHeight, Tiles: clone}, nil
}

// PublicMapView is the wire-format map sent to clients.
type PublicMapView struct {
	Width    int     `json:"width"`
	Height   int     `json:"height"`
	Revision int     `json:"revision"`
	Tiles    [][]int `json:"tiles"`
}

func PublicMap(m *Map, revision int) PublicMapView {
	tiles := make([][]int, len(m.Tiles))
	for i, row := range m.Tiles {
		rowCopy := make([]int, len(row))
		copy(rowCopy, row)
		tiles[i] = rowCopy
	}
	return PublicMapView{Width: MapWidth, Height: MapHeight, Revision: revision, Tiles: tiles}
}
