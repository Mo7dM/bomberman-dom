package game

// Rules are entirely server-controlled — GameRoom is only ever constructed
// with DefaultRules in production (see lobby.StartGame). Unlike the original
// JS, which clamped an untrusted `options` object because its test suite fed
// it arbitrary overrides, Go tests instead copy DefaultRules and tweak the
// fields they care about directly, so no separate validation layer is needed.
type Rules struct {
	TickRate            float64
	SnapshotRate        float64
	BlockDensity        float64
	InitialLives        int
	InitialBombCapacity int
	InitialFlameRange   int
	InitialSpeed        float64
	SpeedIncrease       float64
	MaxSpeed            float64
	MaxBombCapacity     int
	MaxFlameRange       int
	BombFuseMs          float64
	ExplosionDurationMs float64
	RespawnDelayMs      float64
	InvulnerabilityMs   float64
	PowerUpDropChance   float64
	PlayerRadius        float64
	PowerUpRadius       float64
}

var DefaultRules = Rules{
	TickRate:            60,
	SnapshotRate:        20,
	BlockDensity:        0.58,
	InitialLives:        3,
	InitialBombCapacity: 1,
	InitialFlameRange:   2,
	InitialSpeed:        3,
	SpeedIncrease:       0.45,
	MaxSpeed:            5.25,
	MaxBombCapacity:     8,
	MaxFlameRange:       8,
	BombFuseMs:          2_500,
	ExplosionDurationMs: 500,
	RespawnDelayMs:      1_000,
	InvulnerabilityMs:   2_000,
	PowerUpDropChance:   0.35,
	PlayerRadius:        0.32,
	PowerUpRadius:       0.2,
}
