
const PROVIDED_DATA = {"game": {"gamePk": 823244, "date": "2026-03-25", "away": "NYY", "home": "SF", "awayName": "New York Yankees", "homeName": "San Francisco Giants", "park": "Oracle Park", "status": "pregame", "startTimeET": "2026-03-25T20:05:00-04:00", "starters": {"NYY": {"name": "Max Fried", "throws": "L", "era_2025": 2.86, "xwoba_allowed_2025": 0.287}, "SF": {"name": "Logan Webb", "throws": "R", "era_2025": 3.22, "xwoba_allowed_2025": 0.295}}}, "modelRules": {"bvpBlendIfPAAtLeast": 8, "bvpWeight": 0.35, "fallbackWeight": 0.65}, "projectedLineups": {"NYY": [{"name": "Trent Grisham", "mode": "fallback_or_light_bvp", "notes": "Projected leadoff CF; official lineup still TBD"}, {"name": "Aaron Judge", "mode": "blend", "bvp": {"pa": 9, "ab": 7, "h": 3, "hr": 2, "bb": 2, "k": 3, "avg": 0.429, "obp": 0.556, "slg": 1.429}}, {"name": "Cody Bellinger", "mode": "blend", "bvp": {"pa": 30, "ab": 29, "h": 6, "hr": 0, "bb": 1, "k": 4, "avg": 0.207, "obp": 0.233, "slg": 0.241}}, {"name": "Ben Rice", "mode": "fallback_split", "splitVsRHP_2025": {"pa": 411, "avg": 0.269, "hr": 19, "obp": 0.356, "slg": 0.504, "ops": 0.86}}, {"name": "Giancarlo Stanton", "mode": "fallback_or_light_bvp", "bvp": {"pa": 6, "ab": 6, "h": 1, "hr": 0, "bb": 0, "k": 1, "avg": 0.167, "obp": 0.167, "slg": 0.167}}, {"name": "Jazz Chisholm Jr.", "mode": "blend", "bvp": {"pa": 14, "ab": 13, "h": 3, "hr": 0, "bb": 1, "k": 7, "avg": 0.231, "obp": 0.286, "slg": 0.231}}, {"name": "Ryan McMahon", "mode": "fallback", "notes": "Projected 3B; use handedness split fallback until official lineup/posts update"}, {"name": "Jose Caballero", "mode": "fallback_or_light_bvp", "bvp": {"pa": 3, "ab": 3, "h": 0, "hr": 0, "bb": 0, "k": 0, "avg": 0.0, "obp": 0.0, "slg": 0.0}}, {"name": "Austin Wells", "mode": "fallback_split", "splitVsRHP_2025": {"pa": 311, "avg": 0.209, "hr": 15}}], "SF": [{"name": "Heliot Ramos", "mode": "fallback", "notes": "Projected leadoff LF; use split vs LHP if you have it"}, {"name": "Rafael Devers", "mode": "blend", "bvp": {"pa": 9, "ab": 9, "h": 3, "hr": 1, "bb": 0, "k": 2, "avg": 0.333, "obp": 0.333, "slg": 0.667}}, {"name": "Matt Chapman", "mode": "fallback", "notes": "Use split vs LHP if available"}, {"name": "Willy Adames", "mode": "fallback_split", "splitVsRHP_2025_reference_only": {"pa": 506, "avg": 0.233, "hr": 20}, "notes": "Tonight faces a lefty, so replace with vs-LHP split when you have it"}, {"name": "Luis Arraez", "mode": "blend", "bvp": {"pa": 13, "ab": 11, "h": 4, "hr": 0, "bb": 1, "hbp": 1, "k": 1, "avg": 0.364, "obp": 0.462, "slg": 0.364}}, {"name": "Jerar Encarnacion", "mode": "fallback", "notes": "Projected DH"}, {"name": "Jung Hoo Lee", "mode": "fallback_split", "splitVsRHP_2025_reference_only": {"pa": 451, "avg": 0.275, "hr": 5}, "notes": "Tonight faces a lefty, so replace with vs-LHP split when you have it"}, {"name": "Harrison Bader", "mode": "fallback", "notes": "Projected CF"}, {"name": "Patrick Bailey", "mode": "fallback", "notes": "Projected C"}]}};
const SCHEDULE_URL = "https://statsapi.mlb.com/api/v1/schedule?sportId=1&date=";
const LIVE_FEED_URL = (gamePk) => `https://statsapi.mlb.com/api/v1.1/game/${gamePk}/feed/live`;

let games = [];
let selectedGame = null;
let latestFeed = null;
let countdownInterval = null;
let watchInterval = null;
let selectedPick = null;
let lockedPick = null;
let watchSnapshot = null;
let rosterIdMap = {};

const TEAM_LOGOS = {
  NYY: "https://a.espncdn.com/i/teamlogos/mlb/500/nyy.png",
  SF: "https://a.espncdn.com/i/teamlogos/mlb/500/sf.png"
};

const $ = (id) => document.getElementById(id);

function normalizeName(name) {
  return String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function mlbHeadshotUrl(playerId) {
  return `https://img.mlbstatic.com/mlb-photos/image/upload/w_180,q_auto:best/v1/people/${playerId}/headshot/67/current`;
}

function initials(name) {
  return String(name || "")
    .split(" ")
    .filter(Boolean)
    .slice(0,2)
    .map(p => p[0])
    .join("")
    .toUpperCase();
}

function setHomeStatus(text) {
  $('homeStatus').textContent = text;
}

function parseTodayLocal() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

async function loadTodayGames() {
  try {
    setHomeStatus("Loading today's MLB games...");
    const dateStr = parseTodayLocal();
    const res = await fetch(SCHEDULE_URL + dateStr, { mode: 'cors' });
    if (!res.ok) throw new Error(`schedule failed ${res.status}`);
    const data = await res.json();
    games = (data.dates?.[0]?.games || []).map(g => {
      const awayAbbr = g.teams?.away?.team?.abbreviation || g.teams?.away?.team?.fileCode?.toUpperCase() || 'AWY';
      const homeAbbr = g.teams?.home?.team?.abbreviation || g.teams?.home?.team?.fileCode?.toUpperCase() || 'HME';
      const exactTonight = g.gamePk === PROVIDED_DATA.game.gamePk;
      return {
        gamePk: g.gamePk,
        away: awayAbbr,
        home: homeAbbr,
        awayName: g.teams?.away?.team?.name || awayAbbr,
        homeName: g.teams?.home?.team?.name || homeAbbr,
        startTime: exactTonight ? PROVIDED_DATA.game.startTimeET : g.gameDate,
        status: g.status?.detailedState || g.status?.abstractGameState || 'Scheduled',
        park: g.venue?.name || ''
      };
    });
    if (!games.length) throw new Error("no games");
    renderHomeGames();
    setHomeStatus(`Showing ${games.length} game(s) for today.`);
  } catch (err) {
    console.error(err);
    games = [{
      gamePk: PROVIDED_DATA.game.gamePk,
      away: PROVIDED_DATA.game.away,
      home: PROVIDED_DATA.game.home,
      awayName: PROVIDED_DATA.game.awayName,
      homeName: PROVIDED_DATA.game.homeName,
      startTime: PROVIDED_DATA.game.startTimeET,
      status: 'Pregame',
      park: PROVIDED_DATA.game.park
    }];
    renderHomeGames();
    setHomeStatus("Showing Yankees vs Giants fallback card because the live schedule did not load.");
  }
}

function renderHomeGames() {
  $('gamesGrid').innerHTML = games.map(g => `
    <article class="game-card" data-gamepk="${g.gamePk}">
      <div class="game-card-top">
        <div class="team-mini">
          <img src="${teamLogo(g.away)}" alt="${escapeHtml(g.away)} logo" />
          <div>
            <div class="team-mini-name">${escapeHtml(g.away)}</div>
            <div class="game-time">${escapeHtml(g.awayName)}</div>
          </div>
        </div>
        <div class="game-time">@</div>
        <div class="team-mini">
          <img src="${teamLogo(g.home)}" alt="${escapeHtml(g.home)} logo" />
          <div>
            <div class="team-mini-name">${escapeHtml(g.home)}</div>
            <div class="game-time">${escapeHtml(g.homeName)}</div>
          </div>
        </div>
      </div>
      <div class="game-time">${formatET(g.startTime)}</div>
      <div class="game-park">${escapeHtml(g.park || '')}</div>
    </article>
  `).join('');

  document.querySelectorAll('.game-card').forEach(card => {
    card.addEventListener('click', async () => {
      const pk = Number(card.dataset.gamepk);
      const game = games.find(x => x.gamePk === pk);
      await openGame(game);
    });
  });
}

function teamLogo(abbr) {
  return TEAM_LOGOS[abbr] || "https://a.espncdn.com/i/teamlogos/mlb/500/mlb.png";
}

function formatET(iso) {
  return new Intl.DateTimeFormat('en-US', {
    month:'short', day:'numeric', hour:'numeric', minute:'2-digit', timeZone:'America/New_York'
  }).format(new Date(iso)) + " ET";
}

async function openGame(game) {
  selectedGame = game;
  document.getElementById('homeView').classList.remove('active');
  document.getElementById('gameView').classList.add('active');

  $('awayLogo').src = teamLogo(game.away);
  $('homeLogo').src = teamLogo(game.home);
  $('awaySmallLogo').src = teamLogo(game.away);
  $('homeSmallLogo').src = teamLogo(game.home);

  $('awayName').textContent = game.awayName || game.away;
  $('homeName').textContent = game.homeName || game.home;
  $('awayRecord').textContent = game.away;
  $('homeRecord').textContent = game.home;
  $('awayScoreLabel').textContent = game.away;
  $('homeScoreLabel').textContent = game.home;
  $('gameBadge').textContent = game.status || 'Pregame';
  $('countdownSub').textContent = `${formatET(game.startTime)} · ${game.park || ''}`;

  startCountdown(game.startTime);
  renderProjectedLineups();
  await refreshFeed();
}

function startCountdown(startIso) {
  if (countdownInterval) clearInterval(countdownInterval);
  const start = new Date(startIso);
  const tick = () => {
    const now = new Date();
    const diff = start.getTime() - now.getTime();
    if (diff > 0) {
      const hours = String(Math.floor(diff / 3600000)).padStart(2,'0');
      const mins = String(Math.floor((diff % 3600000) / 60000)).padStart(2,'0');
      const secs = String(Math.floor((diff % 60000) / 1000)).padStart(2,'0');
      $('timerLabel').textContent = 'Time until first pitch';
      $('countdownClock').textContent = `${hours}:${mins}:${secs}`;
      $('gameBadge').textContent = 'Pregame';
    } else {
      $('timerLabel').textContent = 'Game status';
      $('countdownClock').textContent = 'LIVE';
    }
  };
  tick();
  countdownInterval = setInterval(tick, 1000);
}

async function refreshFeed() {
  if (!selectedGame) return;
  try {
    const res = await fetch(LIVE_FEED_URL(selectedGame.gamePk), { mode:'cors' });
    if (!res.ok) throw new Error(`feed failed ${res.status}`);
    latestFeed = await res.json();
    buildRosterMap(latestFeed);
    renderLiveState();
    rerenderProjectedLineups();
  } catch (err) {
    console.error(err);
    $('playText').textContent = "Live feed not reachable from this file right now. Run the site with Live Server to enable updates.";
  }
}

function buildRosterMap(feed) {
  rosterIdMap = {};
  const players = feed?.gameData?.players || {};
  Object.entries(players).forEach(([key, value]) => {
    rosterIdMap[normalizeName(value.fullName)] = value.id;
  });
}

function renderLiveState() {
  if (!latestFeed) return;
  const gameData = latestFeed.gameData || {};
  const liveData = latestFeed.liveData || {};
  const linescore = liveData.linescore || {};
  const play = liveData.plays?.currentPlay || null;
  const offense = linescore.offense || {};
  const detailedState = gameData.status?.detailedState || selectedGame.status || 'Pregame';

  $('gameBadge').textContent = detailedState;
  if (/In Progress|Manager Challenge|Review/i.test(detailedState)) {
    $('timerLabel').textContent = 'Game status';
    $('countdownClock').textContent = 'LIVE';
  }

  $('awayScore').textContent = linescore.teams?.away?.runs ?? 0;
  $('homeScore').textContent = linescore.teams?.home?.runs ?? 0;
  $('inning').textContent = `${linescore.inningHalf || '-'} ${linescore.currentInningOrdinal || ''}`.trim();
  $('count').textContent = play ? `${play.count?.balls ?? 0}-${play.count?.strikes ?? 0}` : '-';
  $('outs').textContent = play?.count?.outs ?? linescore.outs ?? '-';
  $('bases').textContent = formatBases(offense);
  $('currentBatter').textContent = play?.matchup?.batter?.fullName || 'Current batter';
  $('currentPitcher').textContent = `Pitcher: ${play?.matchup?.pitcher?.fullName || '-'}`;
  $('playText').textContent = play?.result?.description || detailedState || 'Waiting for live play data...';

  const batter = play?.matchup?.batter;
  if (batter?.id) {
    $('currentBatterImg').src = mlbHeadshotUrl(batter.id);
    $('currentBatterImg').classList.remove('hidden');
  }

  const batterName = batter?.fullName;
  const pitcherTeam = inferPitcherTeam(batterName);
  if (batterName && pitcherTeam) {
    setOddsForPlayerName(batterName, pitcherTeam);
  }
}

function inferPitcherTeam(batterName) {
  const isYankee = PROVIDED_DATA.projectedLineups.NYY.some(p => normalizeName(p.name) === normalizeName(batterName));
  const isGiant = PROVIDED_DATA.projectedLineups.SF.some(p => normalizeName(p.name) === normalizeName(batterName));
  if (isYankee) return 'SF';
  if (isGiant) return 'NYY';
  return null;
}

function formatBases(offense) {
  const runners = [];
  if (offense.first) runners.push('1st');
  if (offense.second) runners.push('2nd');
  if (offense.third) runners.push('3rd');
  return runners.length ? `Runner on ${runners.join(' & ')}` : 'Bases Empty';
}

function renderProjectedLineups() {
  $('awayLineup').innerHTML = PROVIDED_DATA.projectedLineups.NYY.map((p, i) => playerCard(p, 'NYY', i+1)).join('');
  $('homeLineup').innerHTML = PROVIDED_DATA.projectedLineups.SF.map((p, i) => playerCard(p, 'SF', i+1)).join('');
  bindPlayerCards();
  setOddsForPlayer(PROVIDED_DATA.projectedLineups.NYY[1], 'SF');
}

function rerenderProjectedLineups() {
  renderProjectedLineups();
}

function playerCard(player, team, spot) {
  const id = rosterIdMap[normalizeName(player.name)];
  const img = id
    ? `<img class="player-img" src="${mlbHeadshotUrl(id)}" alt="${escapeHtml(player.name)}" />`
    : `<div class="player-fallback">${escapeHtml(initials(player.name))}</div>`;
  const badge = player.bvp ? `BvP PA ${player.bvp.pa}` : (player.splitVsRHP_2025 ? `Split PA ${player.splitVsRHP_2025.pa}` : 'Fallback');
  return `
    <article class="player-card" data-team="${team}" data-index="${spot-1}">
      ${img}
      <div>
        <div class="player-name">${spot}. ${escapeHtml(player.name)}</div>
        <div class="player-meta">${escapeHtml(player.mode.replaceAll('_',' '))}</div>
      </div>
      <div class="bvp-badge">${badge}</div>
    </article>
  `;
}

function bindPlayerCards() {
  document.querySelectorAll('.player-card').forEach(card => {
    card.addEventListener('click', () => {
      document.querySelectorAll('.player-card').forEach(c => c.classList.remove('active'));
      card.classList.add('active');
      const team = card.dataset.team;
      const idx = Number(card.dataset.index);
      const player = PROVIDED_DATA.projectedLineups[team][idx];
      const pitcherTeam = team === 'NYY' ? 'SF' : 'NYY';
      setOddsForPlayer(player, pitcherTeam);
    });
  });
}

function setOddsForPlayerName(name, pitcherTeam) {
  const yankee = PROVIDED_DATA.projectedLineups.NYY.find(p => normalizeName(p.name) === normalizeName(name));
  const giant = PROVIDED_DATA.projectedLineups.SF.find(p => normalizeName(p.name) === normalizeName(name));
  const player = yankee || giant;
  if (!player) return;
  setOddsForPlayer(player, pitcherTeam);
}

function setBar(value, barId, pctId) {
  const pct = Math.round(value * 100);
  $(barId).style.width = pct + '%';
  $(pctId).textContent = pct + '%';
}

function setOddsForPlayer(player, pitcherTeam) {
  const odds = calculateOdds(player, pitcherTeam);
  const pitcher = PROVIDED_DATA.game.starters[pitcherTeam]?.name || 'pitcher';
  $('oddsHeader').textContent = `${player.name} vs ${pitcher}`;
  $('oddsNote').textContent = odds.note;
  setBar(odds.strikeout, 'barStrikeout', 'pctStrikeout');
  setBar(odds.inPlayOut, 'barOut', 'pctOut');
  setBar(odds.onBase, 'barOnBase', 'pctOnBase');
  setBar(odds.homeRun, 'barHr', 'pctHr');
}

function calculateOdds(player, pitcherTeam) {
  const starter = PROVIDED_DATA.game.starters[pitcherTeam];
  const rules = PROVIDED_DATA.modelRules;
  let base = genericBase(player, starter);
  let note = `Using fallback profile against ${starter?.name || 'the opposing starter'}.`;

  if (player.bvp && player.bvp.pa >= rules.bvpBlendIfPAAtLeast) {
    const bvpK = clamp((player.bvp.k || 0) / player.bvp.pa, 0.08, 0.45);
    const bvpHR = clamp((player.bvp.hr || 0) / player.bvp.pa, 0.01, 0.22);
    const rawObp = clamp((player.bvp.obp || 0.31), 0.18, 0.62);
    const bvpOnBase = clamp(rawObp - bvpHR, 0.10, 0.52);
    const bvpOut = clamp(1 - bvpK - bvpOnBase - bvpHR, 0.10, 0.58);
    base = normalize({
      strikeout: base.strikeout * rules.fallbackWeight + bvpK * rules.bvpWeight,
      inPlayOut: base.inPlayOut * rules.fallbackWeight + bvpOut * rules.bvpWeight,
      onBase: base.onBase * rules.fallbackWeight + bvpOnBase * rules.bvpWeight,
      homeRun: base.homeRun * rules.fallbackWeight + bvpHR * rules.bvpWeight
    });
    note = `BvP blended in because ${player.name} has ${player.bvp.pa} PA vs this pitcher.`;
  } else if (player.bvp && player.bvp.pa > 0) {
    note = `Small BvP sample (${player.bvp.pa} PA), so fallback still drives the odds.`;
  }
  return { ...base, note };
}

function genericBase(player, starter) {
  let strikeout = 0.24;
  let homeRun = 0.05;
  let onBase = 0.28;

  const split = player.splitVsRHP_2025 || player.splitVsRHP_2025_reference_only;
  if (split) {
    onBase = clamp((split.obp || (split.avg ? split.avg + 0.07 : 0.31)) - ((split.hr || 10) / Math.max(split.pa || 400, 150)), 0.18, 0.40);
    homeRun = clamp((split.hr || 10) / Math.max(split.pa || 400, 150), 0.02, 0.09);
    strikeout = clamp(0.23 - ((split.avg || 0.240) - 0.240) * 0.45, 0.12, 0.30);
  }

  if (player.name === 'Aaron Judge') { onBase = 0.23; homeRun = 0.12; strikeout = 0.28; }
  if (player.name === 'Ben Rice') { onBase = 0.24; homeRun = 0.08; strikeout = 0.24; }
  if (player.name === 'Luis Arraez') { onBase = 0.34; homeRun = 0.02; strikeout = 0.08; }
  if (player.name === 'Rafael Devers') { onBase = 0.25; homeRun = 0.07; strikeout = 0.23; }

  if (starter?.xwoba_allowed_2025) {
    const adj = (starter.xwoba_allowed_2025 - 0.300);
    onBase = clamp(onBase + adj * 0.45, 0.16, 0.42);
    homeRun = clamp(homeRun + adj * 0.12, 0.015, 0.12);
    strikeout = clamp(strikeout - adj * 0.18, 0.08, 0.34);
  }

  const inPlayOut = clamp(1 - strikeout - onBase - homeRun, 0.18, 0.58);
  return normalize({ strikeout, inPlayOut, onBase, homeRun });
}

function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, x));
}

function normalize(obj) {
  const total = obj.strikeout + obj.inPlayOut + obj.onBase + obj.homeRun;
  return {
    strikeout: obj.strikeout / total,
    inPlayOut: obj.inPlayOut / total,
    onBase: obj.onBase / total,
    homeRun: obj.homeRun / total
  };
}

document.querySelectorAll('.pick-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.pick-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    selectedPick = btn.dataset.pick;
    $('predictionStatus').textContent = `Selected: ${readable(selectedPick)}.`;
  });
});

$('lockBtn').addEventListener('click', () => {
  if (!selectedPick) {
    $('predictionStatus').textContent = 'Choose one of the 4 outcomes first.';
    return;
  }
  if (!latestFeed?.liveData?.plays?.currentPlay) {
    $('predictionStatus').textContent = 'No live at-bat is available yet.';
    return;
  }
  lockedPick = selectedPick;
  watchSnapshot = {
    atBatIndex: latestFeed.liveData.plays.currentPlay.atBatIndex,
    allPlaysLength: latestFeed.liveData.plays.allPlays?.length || 0
  };
  $('predictionStatus').textContent = `Locked ${readable(lockedPick)}. Click Watch At-Bat.`;
});

$('watchBtn').addEventListener('click', () => {
  if (!lockedPick || !watchSnapshot || !selectedGame) {
    $('predictionStatus').textContent = 'Lock a pick first.';
    return;
  }
  if (watchInterval) clearInterval(watchInterval);
  $('predictionStatus').textContent = 'Watching this at-bat...';
  watchInterval = setInterval(checkResolution, 4000);
  checkResolution();
});

$('refreshBtn').addEventListener('click', refreshFeed);
$('backBtn').addEventListener('click', () => {
  document.getElementById('gameView').classList.remove('active');
  document.getElementById('homeView').classList.add('active');
});

async function checkResolution() {
  await refreshFeed();
  if (!latestFeed?.liveData?.plays?.allPlays) return;
  const resolved = resolveAtBat(latestFeed, watchSnapshot);
  if (!resolved) return;
  clearInterval(watchInterval);
  watchInterval = null;
  if (resolved.category === lockedPick) {
    $('resolvedStatus').textContent = `Correct. The at-bat finished as ${readable(resolved.category)}. ${resolved.description || ''}`;
  } else {
    $('resolvedStatus').textContent = `Missed it. You picked ${readable(lockedPick)}, but it finished as ${readable(resolved.category)}. ${resolved.description || ''}`;
  }
  lockedPick = null;
  selectedPick = null;
  watchSnapshot = null;
  document.querySelectorAll('.pick-btn').forEach(b => b.classList.remove('active'));
}

function resolveAtBat(feed, snap) {
  if (!snap) return null;
  const allPlays = feed.liveData?.plays?.allPlays || [];
  const currentPlay = feed.liveData?.plays?.currentPlay || null;

  if (allPlays.length > snap.allPlaysLength) {
    const completed = allPlays.find(p => p.atBatIndex === snap.atBatIndex);
    return mapAtBat(completed);
  }
  if (currentPlay && currentPlay.atBatIndex === snap.atBatIndex && currentPlay.result?.eventType) {
    const mapped = mapAtBat(currentPlay);
    if (mapped && !['pitch','pickoff','stolen_base'].includes((currentPlay.result.eventType || '').toLowerCase())) return mapped;
  }
  return null;
}

function mapAtBat(play) {
  if (!play?.result) return null;
  const et = (play.result.eventType || '').toLowerCase();
  const ev = (play.result.event || '').toLowerCase();
  const desc = play.result.description || '';
  if (et.includes('home_run') || ev.includes('home run')) return { category: 'home_run', description: desc };
  if (et.includes('strikeout') || ev.includes('strikeout')) return { category: 'strikeout', description: desc };
  if (['single','double','triple'].includes(et) || et.includes('walk') || ev.includes('walk') || ev.includes('single') || ev.includes('double') || ev.includes('triple')) return { category: 'on_base', description: desc };
  const outTags = ['field_out','force_out','double_play','triple_play','grounded_into_double_play','sac_fly','sac_bunt','fielders_choice_out','lineout','flyout','groundout','pop_out'];
  if (outTags.some(t => et.includes(t)) || ev.includes('out')) return { category: 'in_play_out', description: desc };
  return null;
}

function readable(key) {
  return ({
    strikeout: 'Strikeout',
    in_play_out: 'In Play - Out',
    on_base: 'On Base',
    home_run: 'Home Run'
  })[key] || key;
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, s => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]));
}

loadTodayGames();
