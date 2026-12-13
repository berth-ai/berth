package broker

import (
	"reflect"

	"github.com/berth-ai/berth/internal/config"
	"github.com/berth-ai/berth/internal/subagents"
)

const (
	// subagentsSyncGroup serializes subagents.sync runs; the
	// subagents.sources verbs use subagentsGroup, so a scan can run
	// during a sync.
	subagentsSyncGroup = "subagents-sync"
	subagentsGroup     = "subagents"
)

func sameSubagents(a, b config.Subagents) bool { return reflect.DeepEqual(a, b) }

// writeSubagentsSettings publishes the sources to SubagentsSettings,
// readable by the agent group.
func (b *Broker) writeSubagentsSettings(s config.Subagents) error {
	if b.SubagentsSettings == "" {
		return nil
	}
	uid, gid := -1, -1
	if b.Agent != nil {
		uid, gid = 0, int(b.Agent.GID)
	}
	return config.WriteSubagentsFile(b.SubagentsSettings, s.Sources, uid, gid)
}

// subagentsStale reports whether SubagentsSettings differs from s.
func (b *Broker) subagentsStale(s config.Subagents) bool {
	if b.SubagentsSettings == "" {
		return false
	}
	pub, err := config.ReadSubagentsFile(b.SubagentsSettings)
	return err != nil || !reflect.DeepEqual(pub, s.Sources)
}

// startSubagentsSync runs the subagents converger as a job.
func (b *Broker) startSubagentsSync() {
	if b.Layer == nil || len(b.SubagentsSync) == 0 {
		return
	}
	work := b.agentWork(b.SubagentsSync[0], b.SubagentsSync[1:], subagents.SyncTimeout)
	if err := b.subRuns.start(b.Jobs, "subagents.sync", subagentsSyncGroup, work, "Subagents changed during the run; running again."); err != nil {
		b.logf("WARNING: subagents sync not started: %v", err)
	}
}
