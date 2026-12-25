import importlib.util
import json
import sys
import pathlib
import shutil
import unittest
import os
import subprocess
import tempfile
from unittest.mock import patch

path = pathlib.Path(__file__).parents[1] / 'cd' / 'widget-boundary-preflight.py'
spec = importlib.util.spec_from_file_location('boundary', path)
boundary = importlib.util.module_from_spec(spec)
spec.loader.exec_module(boundary)
manifest_spec = importlib.util.spec_from_file_location('manifest', path.parent / 'widget-release-capabilities.py')
manifest_module = importlib.util.module_from_spec(manifest_spec)
manifest_spec.loader.exec_module(manifest_module)


class ManifestTest(unittest.TestCase):
    def test_only_explicit_capabilities_on_exact_digests_are_recorded(self):
        digest = 'registry/image@sha256:' + 'a' * 64
        metadata = {'Config': {'Labels': {'org.voiceroom.capabilities': 'widget-boundary-v1'}}, 'RepoDigests': [digest]}
        self.assertEqual(manifest_module.build_manifest(['tag'], lambda _: metadata),
                         {'releases': {digest: ['widget-boundary-v1']}})
        for invalid in [{'Config': {'Labels': {}}, 'RepoDigests': [digest]},
                        {'Config': {'Labels': {'org.voiceroom.capabilities': 'widget-boundary-v1'}}, 'RepoDigests': []}]:
            self.assertEqual(manifest_module.build_manifest(['tag'], lambda _: invalid), {'releases': {}})

    def test_failed_image_inspection_cannot_generate_partial_evidence(self):
        def unavailable(_):
            raise RuntimeError('image inspection unavailable')
        with self.assertRaises(RuntimeError):
            manifest_module.build_manifest(['tag'], unavailable)


class CompatibilityTest(unittest.TestCase):
    def test_legacy_disabled_does_not_require_manifest(self):
        boundary.require_compatible(False, ['old'], {}, lambda _: [])

    def test_activated_floor_requires_each_exact_image_digest(self):
        digest = 'registry/api@sha256:' + 'a' * 64
        boundary.require_compatible(True, ['api'], {'releases': {digest: ['widget-boundary-v1']}}, lambda _: [digest])
        for manifest, resolved in [({}, [digest]), ({'releases': {digest: ['widget-boundary-v1']}}, []),
                                   ({'releases': {digest: ['widget-boundary-v1']}}, ['registry/api@sha256:' + 'b' * 64])]:
            with self.assertRaises(ValueError):
                boundary.require_compatible(True, ['api'], manifest, lambda _: resolved)

    def test_unproven_worker_blocks_whole_release(self):
        digest = 'registry/api@sha256:' + 'a' * 64
        with self.assertRaises(ValueError):
            boundary.require_compatible(True, ['api', 'worker'], {'releases': {digest: ['widget-boundary-v1']}},
                                        lambda image: [digest] if image == 'api' else [])


class DeploymentOrderingTest(unittest.TestCase):
    def run_deploy(self, initial, activate_during_rollout=False, compatible=False, recovery_fails=False, proof_mode='', multiple_owner='', fence_fails=False, legacy_site=False, component='all', rollout_fails=True, edge_required='', edge_available='', services_fail=False, old_gate='', gate_override=None, native='0', private='0', peers='0', livekit_changes=False, quiet_wait=None, gate_changes=False, standby='running_healthy', migration_fails=False):
        with tempfile.TemporaryDirectory() as temporary:
            root = pathlib.Path(temporary)
            tools = root / 'bin'
            tools.mkdir()
            (root / '.env').write_text('VOICEROOM_API_IMAGE=old-api\nVOICEROOM_WORKER_IMAGE=old-worker\nVOICEROOM_WEB_IMAGE=old-web\n')
            if old_gate:
                with (root / '.env').open('a') as source:
                    source.write('VOICEROOM_GATE_IMAGE=' + old_gate + '\n')
            (root / 'floor').write_text(initial)
            (root / 'checkout').write_text('previous\n')
            log = root / 'events'
            legacy_dist = root / 'legacy-site'
            if legacy_site:
                legacy_dist.mkdir()
                (legacy_dist / 'index.html').write_text('<h1>Legacy public site</h1>')
                publisher = root / 'scripts' / 'cd' / 'publish-static.sh'
                publisher.parent.mkdir(parents=True)
                shutil.copyfile(path.parent / publisher.name, publisher)
            def executable(name, body):
                target = tools / name
                target.write_text('#!/bin/bash\nset -e\n' + body)
                target.chmod(0o755)
            executable('git', '''echo "git $*" >> "$EVENTS"
case "$1" in
rev-parse) echo "$PREVIOUS_COMMIT" ;;
checkout) printf '%s\n' "${@: -1}" > checkout ;;
show) case "$2" in
  *widget-release-capabilities.py) cat "$MANIFEST_HELPER" ;;
  *publish-client.sh) printf 'echo "seed client $2" >> "$EVENTS"\n' ;;
  *publish-static.sh) cat "$STATIC_PUBLISHER" ;;
  *) cat "$HELPER" ;;
esac ;;
esac
''')
            executable('sleep', 'echo "sleep $*" >> "$EVENTS"\n')
            executable('docker', '''echo "docker $*" >> "$EVENTS"
# Counts are lists: each reading takes the next one and the last one stays.
next_count() {
  local values=(${!1}) taken=0
  if [ -f "count-$1" ]; then taken=$(cat "count-$1"); fi
  echo $((taken + 1)) > "count-$1"
  if [ "$taken" -ge "${#values[@]}" ]; then taken=$((${#values[@]} - 1)); fi
  if [ "${values[$taken]}" = unreadable ]; then exit 1; fi
  echo "${values[$taken]//_/ }"
}
case "$*" in
*psql*information_schema*) echo boundary ;;
*psql*widget_fence*) if [ "$FENCE_FAILS" = 1 ]; then exit 1; fi ;;
*psql*room_rings*) next_count PRIVATE ;;
*psql*) cat "$FLOOR" ;;
"compose ps --quiet"*)
  echo aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
  if [ "$MULTIPLE_OWNER" = "${@: -1}" ]; then echo bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb; fi ;;
"exec "*" test -s /srv/site/index.html") test -s "$LEGACY_DIST/index.html" ;;
"cp "*":/srv/site/. -") tar -cf - -C "$LEGACY_DIST" . ;;
"compose config --services")
  if [ "$SERVICES_FAIL" = 1 ]; then exit 8; fi
  printf '%s\n' caddy migrate postgres api livekit livekit-gate
  if [ "$(cat checkout)" = candidate ]; then echo new-worker; else echo old-worker; fi ;;
"compose config --format json caddy")
  if [ "$EDGE_AVAILABLE" = no-caddy ]; then echo 'no such service: caddy' >&2; exit 9; fi
  printf '{"services":{"caddy":{"labels":{"org.voiceroom.caddy-compose":"%s"}}}}\n' "$EDGE_AVAILABLE" ;;
"compose run --rm"*migrate) exit "$MIGRATION_EXIT" ;;
"compose config --hash livekit-gate") echo "livekit-gate $GATE_HASH" ;;
"inspect --format"*State.Health*) next_count STANDBY ;;
"inspect --format"*compose.project*) echo stack ;;
"compose up"*)
  if [ "$ACTIVATE" = 1 ]; then echo t > "$FLOOR"; fi
  exit "$ROLLOUT_EXIT" ;;
"compose exec -T api node --input-type=module"*voice_room_api_native_voice_slots) next_count NATIVE ;;
"compose exec -T api node --input-type=module"*voice_room_api_presence_peers) next_count PEERS ;;
"compose config --hash livekit") echo "livekit $LIVEKIT_HASH" ;;
"inspect --format"*config-hash*) echo running-hash ;;
"compose exec -T api node"*)
  if [ "$RECOVERY_FAILS" = 1 ]; then exit 1; fi
  generation=1
  if [ "$PROOF_MODE" = wrong-generation ] && [ "${@: -1}" = verify-disabled ]; then generation=2; fi
  occupancy=true
  if [ "$PROOF_MODE" = missing-occupancy ]; then occupancy=null; fi
  echo '{"ok":true,"admissionDisabled":true,"credentialsRevoked":true,"widgetMediaEmpty":true,"widgetOccupancyEmpty":'"$occupancy"',"widgetApiQuiescent":true,"widgetGateQuiescent":true,"recoveryGeneration":"'"$generation"'","apiOwner":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa","gateOwner":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"}' ;;
"compose exec"*) echo dump ;;
"image inspect --format"*org.voiceroom.requires-caddy-compose*) printf '%s\n' "$EDGE_REQUIRED" ;;
"image inspect --format"*)
  if [ "$COMPATIBLE" = 1 ]; then echo '["registry/image@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]'; else echo '[]'; fi ;;
"image inspect"*)
  if [ "$COMPATIBLE" = 1 ]; then
    echo '[{"Config":{"Labels":{"org.voiceroom.capabilities":"widget-boundary-v1"}},"RepoDigests":["registry/image@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]}]'
  else echo '[{"Config":{"Labels":{}},"RepoDigests":[]}]'; fi ;;
esac
''')
            env = dict(os.environ, PATH=str(tools) + os.pathsep + os.environ['PATH'],
                       EVENTS=str(log), HELPER=str(path), FLOOR=str(root / 'floor'),
                       MANIFEST_HELPER=str(path.parent / 'widget-release-capabilities.py'),
                       STATIC_PUBLISHER=str(path.parent / 'publish-static.sh'),
                       LEGACY_DIST=str(legacy_dist), PREVIOUS_COMMIT='1' * 40 if legacy_site else 'previous',
                       ACTIVATE='1' if activate_during_rollout else '0', ROLLOUT_EXIT='1' if rollout_fails else '0')
            env.update(COMPATIBLE='1' if compatible else '0', RECOVERY_FAILS='1' if recovery_fails else '0')
            env.update(PROOF_MODE=proof_mode, MULTIPLE_OWNER=multiple_owner, FENCE_FAILS='1' if fence_fails else '0')
            env.update(EDGE_REQUIRED=edge_required, EDGE_AVAILABLE=edge_available, SERVICES_FAIL='1' if services_fail else '0')
            env.update(NATIVE=native, PRIVATE=private, PEERS=peers,
                       LIVEKIT_HASH='new-hash' if livekit_changes else 'running-hash',
                       GATE_HASH='new-hash' if gate_changes else 'running-hash', STANDBY=standby,
                       MIGRATION_EXIT='1' if migration_fails else '0')
            env.pop('DEPLOY_QUIET_WAIT_SECONDS', None)
            if quiet_wait is not None:
                env['DEPLOY_QUIET_WAIT_SECONDS'] = quiet_wait
            env.pop('VOICEROOM_GATE_IMAGE', None)
            if gate_override is not None:
                env['VOICEROOM_GATE_IMAGE'] = gate_override
            script = pathlib.Path(__file__).parents[1] / 'cd' / 'remote-deploy.sh'
            result = subprocess.run(['bash', str(script), str(root), 'candidate', 'new-api', 'new-worker', 'new-web', component],
                                    env=env, capture_output=True, text=True)
            if legacy_site:
                current = root / 'static' / 'site' / 'current'
                self.assertEqual((current / 'index.html').read_text(), (legacy_dist / 'index.html').read_text())
                self.assertEqual(current.readlink(), pathlib.Path('releases', env['PREVIOUS_COMMIT']))
            return result, log.read_text(), (root / '.env').read_text()

    def test_busy_api_refuses_before_mutating_stack(self):
        for busy in [{'native': '2'}, {'private': '1'}, {'native': 'unreadable'}, {'private': 'unreadable'}]:
            with self.subTest(busy=busy):
                result, events, environment = self.run_deploy('t', compatible=True, component='api', rollout_fails=False, **busy)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('nothing was changed', result.stderr)
                self.assertNotIn('pg_dump', events)
                self.assertNotIn('docker compose up', events)
                self.assertIn('VOICEROOM_API_IMAGE=old-api', environment)

    def test_people_in_rooms_do_not_hold_a_rollout_even_with_a_new_gate(self):
        result, events, environment = self.run_deploy('t', compatible=True, component='api', peers='9',
                                                      gate_override='new-gate', rollout_fails=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('docker compose up', events)
        self.assertIn('VOICEROOM_GATE_IMAGE=new-gate', environment)

    def test_rollout_waits_for_calls_to_end_before_the_backup(self):
        result, events, _ = self.run_deploy('t', compatible=True, component='api', native='1 1 0', private='0',
                                            quiet_wait='600', rollout_fails=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('native voice slots: 1, private calls: 0', result.stdout)
        self.assertLess(events.rindex('sleep 5'), events.index('pg_dump'))

    def test_a_call_started_during_the_pull_is_waited_for_too(self):
        result, events, _ = self.run_deploy('t', compatible=True, component='api', private='0 1 0',
                                            quiet_wait='600', rollout_fails=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertLess(events.index('docker pull'), events.index('sleep 5'))
        self.assertLess(events.index('sleep 5'), events.index('docker compose up'))

    def test_a_malformed_wait_changes_nothing(self):
        result, events, _ = self.run_deploy('t', component='api', quiet_wait='soon')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('pg_dump', events)

    def test_replacing_livekit_needs_empty_voice(self):
        for peers, code in [('3', 1), ('unreadable', 1), ('0', 0)]:
            with self.subTest(peers=peers):
                result, events, environment = self.run_deploy('t', compatible=True, component='api', peers=peers,
                                                              livekit_changes=True, rollout_fails=False)
                self.assertEqual(result.returncode, code, result.stderr)
                if code:
                    self.assertNotIn('docker compose up', events)
                    self.assertIn('VOICEROOM_API_IMAGE=old-api', environment)
                    self.assertIn('git checkout --quiet --detach previous', events)

    def test_the_new_gate_is_ready_before_any_container_stops(self):
        for component in ['api', 'all']:
            with self.subTest(component=component):
                result, events, _ = self.run_deploy('t', compatible=True, component=component, gate_changes=True,
                                                    standby='running_starting running_healthy', rollout_fails=False)
                self.assertEqual(result.returncode, 0, result.stderr)
                migrated = events.index('docker compose run --rm --no-deps -T migrate\n')
                started = events.index('docker compose run --detach --no-deps --use-aliases --name stack-livekit-gate-standby livekit-gate\n')
                ready = events.rindex('State.Health.Status')
                replaced = events.index('docker compose up')
                self.assertEqual(sorted([migrated, started, ready, replaced]), [migrated, started, ready, replaced])
                self.assertGreater(events.rindex('docker rm --force stack-livekit-gate-standby'), events.rindex('docker compose up'))

    def test_a_gate_that_does_not_start_leaves_the_stack_running(self):
        result, events, environment = self.run_deploy('t', compatible=True, component='api', gate_changes=True,
                                                      standby='running_starting exited_unhealthy', rollout_fails=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('the running one was not touched', result.stderr)
        self.assertNotIn('docker compose up', events)
        self.assertGreater(events.rindex('docker rm --force stack-livekit-gate-standby'), events.index('--use-aliases'))
        self.assertIn('VOICEROOM_API_IMAGE=old-api', environment)

    def test_a_gate_compose_keeps_gets_no_standby(self):
        result, events, _ = self.run_deploy('t', compatible=True, component='api', rollout_fails=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn('--use-aliases', events)

    def test_someone_joining_during_the_gate_boot_still_holds_a_livekit_replacement(self):
        result, events, environment = self.run_deploy('t', compatible=True, component='api', peers='0 2',
                                                      livekit_changes=True, gate_changes=True, rollout_fails=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('people in voice: 2', result.stderr)
        self.assertNotIn('docker compose up', events)
        self.assertIn('VOICEROOM_API_IMAGE=old-api', environment)

    def test_a_call_started_during_the_gate_boot_is_waited_for(self):
        result, events, _ = self.run_deploy('t', compatible=True, component='api', private='0 0 1 0', quiet_wait='600',
                                            gate_changes=True, rollout_fails=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertLess(events.index('--use-aliases'), events.index('sleep 5'))
        self.assertLess(events.index('sleep 5'), events.index('docker compose up'))

    def test_failed_migration_leaves_the_stack_running(self):
        result, events, environment = self.run_deploy('t', compatible=True, component='api', migration_fails=True,
                                                      rollout_fails=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('docker compose up', events)
        self.assertIn('VOICEROOM_API_IMAGE=old-api', environment)

    def test_a_full_rollout_replaces_the_edge_after_the_backend(self):
        result, events, _ = self.run_deploy('t', compatible=True, component='all', rollout_fails=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        backend = events.index('docker compose up -d --wait --wait-timeout 300 --remove-orphans --no-deps postgres api livekit livekit-gate new-worker\n')
        self.assertLess(backend, events.index('docker compose up -d --wait --wait-timeout 300 --no-deps caddy\n'))

    def test_explicit_gate_is_pulled_persisted_and_restored_on_failure(self):
        result, events, environment = self.run_deploy('t', compatible=True, old_gate='old-gate', gate_override='new-gate')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('docker pull --quiet new-gate', events)
        self.assertIn('image inspect --format {{json .RepoDigests}} new-gate', events)
        self.assertIn('image inspect --format {{json .RepoDigests}} old-gate', events)
        self.assertIn('VOICEROOM_GATE_IMAGE=old-gate', environment)

    def test_empty_override_clears_pin_and_falls_back_to_api(self):
        result, events, environment = self.run_deploy('f', old_gate='old-gate', gate_override='', rollout_fails=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('VOICEROOM_GATE_IMAGE=\n', environment)
        self.assertNotIn('docker pull --quiet old-gate', events)

    def test_api_rollout_replaces_the_backend_and_leaves_edge_image_and_service_untouched(self):
        result, events, environment = self.run_deploy('t', compatible=True, component='api', rollout_fails=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('VOICEROOM_WEB_IMAGE=old-web', environment)
        self.assertIn('VOICEROOM_API_IMAGE=new-api', environment)
        self.assertNotIn('docker pull --quiet new-web', events)
        self.assertNotIn('seed client', events)
        self.assertIn('docker compose up -d --wait --wait-timeout 300 --remove-orphans --no-deps postgres api livekit livekit-gate new-worker\n', events)

    def test_api_rollback_rediscovers_services_in_the_restored_checkout(self):
        result, events, environment = self.run_deploy('f', component='api')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('VOICEROOM_API_IMAGE=old-api', environment)
        self.assertIn('docker compose up -d --wait --wait-timeout 300 --remove-orphans --no-deps postgres api livekit livekit-gate new-worker\n', events)
        restore = events.index('git checkout --quiet --detach previous')
        rediscover = events.index('docker compose config --services', restore)
        self.assertIn('docker compose up -d --remove-orphans --no-deps migrate postgres api livekit livekit-gate old-worker\n', events[rediscover:])

    def test_api_service_discovery_failure_stops_before_compose_up(self):
        result, events, environment = self.run_deploy('f', component='api', services_fail=True, rollout_fails=False)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('VOICEROOM_API_IMAGE=old-api', environment)
        self.assertNotIn('docker compose up', events)

    def test_web_rollout_seeds_legacy_assets_and_replaces_only_the_edge(self):
        result, events, environment = self.run_deploy('t', compatible=True, component='web', rollout_fails=False,
                                                      edge_required='1', edge_available='2')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('VOICEROOM_API_IMAGE=old-api', environment)
        self.assertIn('VOICEROOM_WORKER_IMAGE=old-worker', environment)
        self.assertIn('VOICEROOM_WEB_IMAGE=new-web', environment)
        self.assertNotIn('pg_dump', events)
        self.assertNotIn('git checkout', events)
        self.assertNotIn('docker pull --quiet new-api', events)
        self.assertLess(events.index('seed client widget'), events.index('docker compose up'))
        self.assertLess(events.index('seed client admin'), events.index('docker compose up'))
        self.assertIn('docker compose up -d --wait --wait-timeout 300 --no-deps caddy\n', events)

    def test_web_rollout_requires_matching_host_compose_before_changing_state(self):
        for available in ['no-caddy', '', '1']:
            with self.subTest(available=available):
                result, events, environment = self.run_deploy('f', component='web', rollout_fails=False,
                                                              edge_required='2', edge_available=available)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('deploy the API release carrying the required Compose change first', result.stderr)
                self.assertIn('VOICEROOM_WEB_IMAGE=old-web', environment)
                self.assertNotIn('git checkout', events)
                self.assertNotIn('seed client', events)
                self.assertNotIn('docker compose up', events)

    def test_web_rollout_failure_restores_only_the_previous_edge(self):
        result, events, environment = self.run_deploy('t', compatible=True, component='web')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('VOICEROOM_WEB_IMAGE=old-web', environment)
        self.assertNotIn('WIDGET_ENABLED=', environment)
        self.assertNotIn('widget-recovery.ts', events)
        self.assertIn('docker compose up -d --no-deps caddy\n', events)

    def test_first_rollout_seeds_the_legacy_site_before_compose_recreation(self):
        result, events, _ = self.run_deploy('f', legacy_site=True)
        self.assertIn('published site', result.stdout)
        self.assertLess(events.index('docker cp'), events.index('docker compose up'))

    def test_disabled_first_rollout_can_restore_legacy(self):
        result, events, environment = self.run_deploy('f')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('git checkout --quiet --detach previous', events)
        self.assertIn('VOICEROOM_API_IMAGE=old-api', environment)

    def test_activated_floor_rejects_before_checkout_or_env_mutation(self):
        result, events, environment = self.run_deploy('t')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('git checkout', events)
        self.assertNotIn('docker compose up', events)
        self.assertIn('VOICEROOM_API_IMAGE=old-api', environment)

    def test_err_trap_rechecks_floor_before_restoring_old_environment(self):
        result, events, environment = self.run_deploy('f', True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('git checkout --quiet --detach candidate', events)
        self.assertNotIn('git checkout --quiet --detach previous', events)
        self.assertIn('VOICEROOM_API_IMAGE=new-api', environment)


    def test_compatible_activated_rollback_requires_recovery_and_forces_flag_off(self):
        result, events, environment = self.run_deploy('t', compatible=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('widget-recovery.ts recover', events)
        self.assertIn('widget-recovery.ts verify-disabled', events)
        self.assertLess(events.index('widget-recovery.ts verify-disabled'), events.index('git checkout --quiet --detach previous'))
        self.assertIn('VOICEROOM_API_IMAGE=old-api', environment)
        self.assertIn('WIDGET_ENABLED=false', environment)
        self.assertIn('rollback stack restoration failed; operator repair required', result.stderr)

    def test_failed_recovery_never_restores_even_compatible_stack(self):
        result, events, environment = self.run_deploy('t', compatible=True, recovery_fails=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('git checkout --quiet --detach previous', events)
        self.assertIn('VOICEROOM_API_IMAGE=new-api', environment)

    def test_missing_occupancy_proof_never_restores_compatible_stack(self):
        result, events, _ = self.run_deploy('t', compatible=True, proof_mode='missing-occupancy')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('git checkout --quiet --detach previous', events)

    def test_changed_recovery_generation_never_restores_compatible_stack(self):
        result, events, _ = self.run_deploy('t', compatible=True, proof_mode='wrong-generation')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn('git checkout --quiet --detach previous', events)

    def test_owner_lock_loss_after_receipts_never_restores_compatible_stack(self):
        result, events, _ = self.run_deploy('t', compatible=True, fence_fails=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('widget-recovery.ts verify-disabled', events)
        self.assertNotIn('git checkout --quiet --detach previous', events)

    def test_multiple_api_or_gate_refuses_widget_recovery(self):
        for service in ('api', 'livekit-gate'):
            result, events, _ = self.run_deploy('t', compatible=True, multiple_owner=service)
            self.assertNotEqual(result.returncode, 0)
            self.assertNotIn('widget-recovery.ts recover', events)
            self.assertNotIn('git checkout --quiet --detach previous', events)


class ActivationTest(unittest.TestCase):
    def activation(self, old_worker=False, database_failure=False, multiple_owner='', old_gate=False, unproven_gate=False):
        digest = 'registry/image@sha256:' + 'a' * 64
        queries = []
        def invoke(*arguments):
            command = ' '.join(arguments)
            if 'psql' in command:
                if database_failure:
                    raise RuntimeError('database unavailable')
                queries.append(arguments[-1])
                if 'information_schema' in command:
                    return 'boundary'
                if 'UPDATE widget_boundary_activation' in command:
                    return ''
                return 'f'
            if arguments[:4] == ('docker', 'compose', 'ps', '--quiet'):
                if arguments[-1] == multiple_owner:
                    return 'a' * 64 + '\n' + 'b' * 64
                return ('b' if arguments[-1] == 'media-processing' else 'c' if arguments[-1] == 'livekit-gate' else 'a') * 64
            if arguments[:6] == ('docker', 'compose', 'exec', '-T', 'api', 'node'):
                return json.dumps({'ok': True, 'admissionDisabled': True, 'credentialsRevoked': True,
                    'widgetMediaEmpty': True, 'widgetOccupancyEmpty': True, 'widgetApiQuiescent': True,
                    'widgetGateQuiescent': True, 'recoveryGeneration': '0',
                    'apiOwner': 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
                    'gateOwner': 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'})
            if arguments[:2] == ('docker', 'inspect'):
                image = 'old-image' if (old_worker and arguments[-1] == 'b' * 64) or (old_gate and arguments[-1] == 'c' * 64) else 'new-image'
                return json.dumps([{'State': {'Running': True}, 'Image': image}])
            if '{{.Id}}' in arguments:
                return 'new-image'
            if '{{json .RepoDigests}}' in arguments:
                return json.dumps([] if unproven_gate and arguments[-1] == 'gate' else [digest])
            raise AssertionError(arguments)
        with tempfile.TemporaryDirectory() as directory:
            manifest = pathlib.Path(directory) / 'manifest.json'
            manifest.write_text(json.dumps({'releases': {digest: ['widget-boundary-v1']}}))
            with patch.object(boundary, 'run', invoke), patch.object(sys, 'argv', ['helper', '--activate', str(manifest)] + ['api', 'gate', 'worker', 'web', 'old-api', 'old-gate', 'old-worker', 'old-web']):
                if old_worker or old_gate or unproven_gate or database_failure or multiple_owner:
                    with self.assertRaises((ValueError, RuntimeError)):
                        boundary.main()
                else:
                    boundary.main()
        return queries

    def test_activation_requires_running_boundary_readers_and_uses_recovery_lock(self):
        queries = self.activation()
        activation = next(query for query in queries if 'UPDATE widget_boundary_activation' in query)
        self.assertIn("pg_advisory_xact_lock(hashtext('voice-room:widget-recovery'))", activation)
        self.assertIn('widget_boundary_required=true, widget_admission_enabled=true', activation)

    def test_old_worker_refuses_activation_before_floor_or_admission_change(self):
        self.assertFalse(any('UPDATE widget_boundary_activation' in query for query in self.activation(old_worker=True)))

    def test_gate_must_be_proven_and_running_at_the_pinned_image(self):
        self.assertFalse(any('UPDATE widget_boundary_activation' in query for query in self.activation(old_gate=True)))
        self.assertFalse(any('UPDATE widget_boundary_activation' in query for query in self.activation(unproven_gate=True)))

    def test_database_failure_cannot_mean_first_disabled_rollout(self):
        self.assertEqual(self.activation(database_failure=True), [])

    def test_multiple_api_or_gate_refuses_activation_before_state_change(self):
        for service in ('api', 'livekit-gate'):
            self.assertFalse(any('UPDATE widget_boundary_activation' in query for query in self.activation(multiple_owner=service)))

    def test_receipt_rejects_missing_or_invalid_generation_and_owners(self):
        valid = {'ok': True, 'admissionDisabled': True, 'credentialsRevoked': True,
                 'widgetMediaEmpty': True, 'widgetOccupancyEmpty': True, 'widgetApiQuiescent': True,
                 'widgetGateQuiescent': True, 'recoveryGeneration': '1',
                 'apiOwner': 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
                 'gateOwner': 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'}
        self.assertEqual(boundary.require_recovery_receipt(valid)[0], '1')
        for field, value in [('recoveryGeneration', None), ('recoveryGeneration', 'oops'),
                             ('recoveryGeneration', '-1'), ('recoveryGeneration', '9223372036854775808'),
                             ('apiOwner', None), ('gateOwner', 'not-a-uuid')]:
            with self.assertRaises(ValueError):
                boundary.require_recovery_receipt({**valid, field: value})


if __name__ == '__main__':
    unittest.main()
