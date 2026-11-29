package migrator

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"

	"gorm.io/gorm"

	"github.com/andikapradanaarif/vishnu/migration"
)

var ErrNoDownMigration = errors.New("no down migration file found")

type Runner struct {
	db *gorm.DB
}

func New(db *gorm.DB) *Runner {
	return &Runner{db: db}
}

func (r *Runner) EnsureTable() error {
	sql, err := migration.GetCreateMigrationsTableSQL()
	if err != nil {
		return fmt.Errorf("load migrations table SQL: %w", err)
	}
	if err := r.db.Exec(sql).Error; err != nil {
		return fmt.Errorf("create migrations table: %w", err)
	}
	return nil
}

func (r *Runner) Up() error {
	return r.withAdvisoryLock(context.Background(), r.up)
}

func (r *Runner) up() error {
	for _, m := range migration.MigrationOrder {
		applied, err := r.isApplied(m)
		if err != nil {
			return fmt.Errorf("check migration status for %s: %w", m, err)
		}
		if applied {
			slog.Info("Skipping already applied migration", "name", m)
			continue
		}

		slog.Info("Running migration", "name", m)
		sqlScript, err := migration.GetMigrationSQL(m)
		if err != nil {
			return fmt.Errorf("load migration %s: %w", m, err)
		}

		if err := r.execInTx(func(tx *gorm.DB) error {
			if err := tx.Exec(sqlScript).Error; err != nil {
				return err
			}
			return tx.Exec("INSERT INTO migrations (name) VALUES ($1)", m).Error
		}); err != nil {
			return fmt.Errorf("execute migration %s: %w", m, err)
		}
		slog.Info("Migration applied successfully", "name", m)
	}
	slog.Info("All migrations completed successfully")
	return nil
}

func (r *Runner) Down() error {
	return r.withAdvisoryLock(context.Background(), r.down)
}

func (r *Runner) down() error {
	last, err := r.lastApplied()
	if err != nil {
		return fmt.Errorf("get last applied migration: %w", err)
	}
	if last == "" {
		slog.Info("No migrations to roll back")
		return nil
	}

	sqlScript, err := migration.GetDownMigrationSQL(last)
	if err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return fmt.Errorf("%w: %s", ErrNoDownMigration, last)
		}
		return fmt.Errorf("load down migration for %s: %w", last, err)
	}

	slog.Info("Rolling back migration", "name", last)
	if err := r.execInTx(func(tx *gorm.DB) error {
		if err := tx.Exec(sqlScript).Error; err != nil {
			return err
		}
		return tx.Exec("DELETE FROM migrations WHERE name = $1", last).Error
	}); err != nil {
		return fmt.Errorf("execute down migration %s: %w", last, err)
	}
	slog.Info("Migration rolled back successfully", "name", last)
	return nil
}

type Status struct {
	Name    string
	Applied bool
}

func (r *Runner) Status() ([]Status, error) {
	applied, err := r.appliedSet()
	if err != nil {
		return nil, fmt.Errorf("load applied migrations: %w", err)
	}
	out := make([]Status, 0, len(migration.MigrationOrder))
	for _, m := range migration.MigrationOrder {
		out = append(out, Status{Name: m, Applied: applied[m]})
	}
	return out, nil
}

func (r *Runner) Version() (string, error) {
	return r.lastApplied()
}

func (r *Runner) isApplied(name string) (bool, error) {
	var count int64
	if err := r.db.Raw(migration.GetCheckMigrationSQL(), name).Scan(&count).Error; err != nil {
		return false, err
	}
	return count > 0, nil
}

func (r *Runner) lastApplied() (string, error) {
	var name string
	if err := r.db.Raw("SELECT name FROM migrations ORDER BY id DESC LIMIT 1").Scan(&name).Error; err != nil {
		return "", err
	}
	return name, nil
}

func (r *Runner) appliedSet() (map[string]bool, error) {
	var names []string
	if err := r.db.Raw("SELECT name FROM migrations ORDER BY id ASC").Scan(&names).Error; err != nil {
		return nil, err
	}
	set := make(map[string]bool, len(names))
	for _, n := range names {
		set[n] = true
	}
	return set, nil
}

// migrationLockKey is a stable application-scoped Postgres advisory lock key.
// It prevents two simultaneously booting API instances from interleaving DDL
// or migrations-table writes. Session-level locks still release if a holder
// crashes, so a failed migration cannot deadlock future boots.
const migrationLockKey int64 = 731205804997

func (r *Runner) withAdvisoryLock(ctx context.Context, fn func() error) error {
	sqlDB, err := r.db.DB()
	if err != nil {
		return fmt.Errorf("open migration database handle: %w", err)
	}
	conn, err := sqlDB.Conn(ctx)
	if err != nil {
		return fmt.Errorf("pin migration lock connection: %w", err)
	}
	defer func() { _ = conn.Close() }()

	if _, err := conn.ExecContext(ctx, "SELECT pg_advisory_lock($1)", migrationLockKey); err != nil {
		return fmt.Errorf("acquire migration lock: %w", err)
	}
	defer func() {
		if _, err := conn.ExecContext(context.Background(), "SELECT pg_advisory_unlock($1)", migrationLockKey); err != nil {
			slog.Warn("Failed to release the migration advisory lock", "error", err)
		}
	}()

	return fn()
}

func (r *Runner) execInTx(fn func(tx *gorm.DB) error) error {
	tx := r.db.Begin()
	if tx.Error != nil {
		return tx.Error
	}
	if err := fn(tx); err != nil {
		tx.Rollback()
		return err
	}
	return tx.Commit().Error
}
