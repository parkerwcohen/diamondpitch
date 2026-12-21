-- Default, versioned odds configuration and the Phase 2 placeholder model.
insert into public.odds_config_versions (version, reward_factor, base_reward, min_multiplier, max_multiplier, active)
values ('cfg-1', 0.90, 10, 1.0, 50, true)
on conflict (version) do nothing;

insert into public.model_versions (name, description, params, validated)
values ('v0-league-average',
        'Placeholder: every batter gets league-average odds from the previous season totals. Replaced in Phase 3.',
        '{}'::jsonb, false)
on conflict (name) do nothing;
