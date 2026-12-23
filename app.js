import { initializeApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getFirestore, doc, setDoc, getDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-firestore.js";

// Helper to determine if we are in admin mode
function checkAdminMode() {
  return window.location.pathname.includes('/admin') ||
    window.location.pathname.endsWith('admin.html') ||
    window.location.search.includes('admin=true') ||
    window.location.hash.includes('admin');
}

// Firebase Configuration (freedomrent-proo)
const firebaseConfig = {
  apiKey: "AIzaSyDjnMhOBc3fMKVXJMigSzcdSm1-nvBL7lg",
  authDomain: "freedomrent-proo.firebaseapp.com",
  projectId: "freedomrent-proo",
  storageBucket: "freedomrent-proo.appspot.com",
  messagingSenderId: "48447167796",
  appId: "1:48447167796:web:4947bd5b46a15f11225961"
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);

// Check if we are loading a specific history game from the URL path (e.g. /1717233959)
const pathIdMatch = window.location.pathname.match(/^\/(\d+)\/?$/);
const urlParams = new URLSearchParams(window.location.search);
const activeGameId = (pathIdMatch ? pathIdMatch[1] : null) || urlParams.get('game_id');

// Initialize the document reference based on URL
let mixerDocRef;
if (activeGameId) {
  mixerDocRef = doc(db, "mixers_history", activeGameId);
} else {
  mixerDocRef = doc(db, "mixers", "current_mixer");
}

// Application State
const appState = {
  isAdmin: checkAdminMode(),
  currentView: checkAdminMode() ? 'court-setup' : 'user-landing',
  currentStage: 1, // 1: Qualifying, 2: Final Stage
  stage1Courts: null,
  draftingStyle: 'snake', // 'snake' | 'skill-grouped'
  seedingLogic: 'score-based', // 'score-based' | 'rank-based'
  stage2ViewingQualifying: false,
  stage2PreviewTiers: [],
  leaderboardViewMode: 'cumulative', // 'cumulative' | 'stage2' | 'stage1'
  overviewViewStage: null,

  // List of 6 Courts
  courts: Array.from({ length: 6 }, (_, i) => ({
    courtNumber: i + 1,
    courtName: '',
    isActive: false,
    players: [], // Array of Player objects: { name, totalScore, initialIndex }
    matches: [], // Array of Match objects
    activeRound: 1
  })),

  // Selection States
  selectedCourtNumber: 1, // Currently selected court in Entry & Dashboard
  viewingRound: 1, // Currently viewed round in Dashboard

  // Temporary Entry state to preserve progress during court tab switching
  entryState: {
    // courtNumber -> { names: ['...', '...'], count: 4|5|6 }
  },

  avatars: {}, // Global clean player name -> avatar URL or base64 map
  playerProfiles: {}, // Global clean player name -> { reclubUserId, reclubUsername, avatarUrl }
  reclubMeet: null, // Last imported Reclub meet metadata { code, name, url }

  // Modal Scoring State
  modal: {
    open: false,
    courtNumber: 1,
    matchIndex: 0,
    score1: 15,
    score2: 10
  }
};

window.appState = appState;
window.navigateTo = navigateTo;

let confirmCallback = null;
let editingCourtNumber = null;
let debounceTimer = null;
let editingPlayerKey = null; // Format: "courtNumber-idx"
let unsubscribeMixer = null;
let reconnectTimeout = null;
let lastSyncTime = 0;

function showCourtNameModal(courtNumber) {
  editingCourtNumber = courtNumber;
  const modal = document.getElementById('court-name-modal');
  if (!modal) return;

  const titleEl = document.getElementById('court-name-modal-title');
  const inputEl = document.getElementById('court-name-modal-input');

  if (titleEl) {
    titleEl.textContent = `Rename Court ${courtNumber}`;
  }

  const court = appState.courts.find(c => c.courtNumber === courtNumber);
  const currentName = court && court.courtName ? court.courtName : `Court ${courtNumber}`;
  if (inputEl) {
    inputEl.value = currentName;
  }

  modal.classList.remove('view-hidden');
  setTimeout(() => {
    document.body.classList.add('modal-open');
    if (inputEl) {
      inputEl.focus();
      inputEl.select();
    }
  }, 50);
}

function hideCourtNameModal() {
  const modal = document.getElementById('court-name-modal');
  if (modal) {
    modal.classList.add('view-hidden');
    document.body.classList.remove('modal-open');
  }
  editingCourtNumber = null;
}

function saveCourtNameFromModal() {
  if (!editingCourtNumber) return;
  const inputEl = document.getElementById('court-name-modal-input');
  if (!inputEl) return;

  let finalName = (inputEl.value || '').trim();
  if (!finalName) {
    finalName = `Court ${editingCourtNumber}`;
  }

  const court = appState.courts.find(c => c.courtNumber === editingCourtNumber);
  if (court) {
    court.courtName = finalName;
    saveStateToCloud();
  }

  hideCourtNameModal();
  render();
}

function showCustomConfirm(title, message, icon, onConfirm) {
  const modal = document.getElementById('confirm-modal');
  if (!modal) return;

  const titleEl = document.getElementById('confirm-modal-title');
  const messageEl = document.getElementById('confirm-modal-message');
  const iconEl = document.getElementById('confirm-modal-icon');

  if (titleEl) titleEl.textContent = title;
  if (messageEl) messageEl.textContent = message;
  if (iconEl) iconEl.textContent = icon || 'warning';

  confirmCallback = onConfirm;

  modal.classList.remove('view-hidden');
  setTimeout(() => {
    document.body.classList.add('modal-open');
  }, 10);
}

function hideCustomConfirm() {
  const modal = document.getElementById('confirm-modal');
  if (modal) {
    modal.classList.add('view-hidden');
    const otherOpenModal = Array.from(document.querySelectorAll('.modal-overlay:not(.view-hidden)'))
      .some(el => el !== modal);
    if (!otherOpenModal) {
      document.body.classList.remove('modal-open');
    }
  }
}

function comparePlayersByStanding(a, b) {
  const scoreDiff = (b.totalScore || 0) - (a.totalScore || 0);
  if (scoreDiff !== 0) return scoreDiff;
  const ptsDiff = (b.pointsPlayed || 0) - (a.pointsPlayed || 0);
  if (ptsDiff !== 0) return ptsDiff;
  return (a.initialIndex ?? 0) - (b.initialIndex ?? 0);
}

function hasCompletedMatchesInTournament() {
  const checkCourts = (courtsList) => Array.isArray(courtsList) && courtsList.some(c =>
    c && Array.isArray(c.matches) && c.matches.some(m => m && m.isCompleted)
  );
  return checkCourts(appState.courts) || checkCourts(appState.stage1Courts);
}

function resetToFreshStage1State({ clearActiveCourts = false } = {}) {
  appState.currentStage = 1;
  appState.stage1Courts = null;
  appState.stage2ViewingQualifying = false;
  appState.stage2PreviewTiers = [];
  appState.overviewViewStage = 1;
  if (clearActiveCourts && Array.isArray(appState.courts)) {
    appState.courts.forEach(c => {
      if (c) {
        c.players = [];
        c.matches = [];
        c.activeRound = 1;
      }
    });
  }
}


// Match Model Class
class Match {
  constructor(team1Player1, team1Player2, team2Player1, team2Player2) {
    this.team1Player1 = team1Player1;
    this.team1Player2 = team1Player2;
    this.team2Player1 = team2Player1;
    this.team2Player2 = team2Player2;
    this.team1Score = null;
    this.team2Score = null;
    this.isCompleted = false;
  }
}

// Player Model Class
class Player {
  constructor(name, initialIndex) {
    this.name = name;
    this.totalScore = 0;
    this.pointsPlayed = 0;
    this.initialIndex = initialIndex;
  }
}

function getCourtName(courtNumber, stage = 1) {
  if (!courtNumber) return 'N/A';
  const courtsSource = (stage === 1) ? (appState.stage1Courts || appState.courts) : appState.courts;
  if (!courtsSource) return `Court ${courtNumber}`;
  const court = courtsSource.find(c => c.courtNumber === courtNumber);
  return court && court.courtName ? court.courtName : `Court ${courtNumber}`;
}

function recalculateScoresForCourt(court) {
  if (!court || !court.players) return;

  // 1. Reset all players scores to 0
  court.players.forEach(p => {
    p.totalScore = 0;
    p.pointsPlayed = 0;
  });

  // 2. Iterate through all completed matches and add the point differentials to players
  if (court.matches) {
    court.matches.forEach(match => {
      if (match.isCompleted && match.team1Score !== null && match.team2Score !== null &&
          match.team1Player1 && match.team1Player2 && match.team2Player1 && match.team2Player2) {
        const diff1 = match.team1Score - match.team2Score;
        const diff2 = match.team2Score - match.team1Score;

        // Safely find player in court.players and increment
        const p1 = court.players.find(p => p.name === match.team1Player1.name);
        if (p1) { p1.totalScore += diff1; p1.pointsPlayed += match.team1Score; }

        const p2 = court.players.find(p => p.name === match.team1Player2.name);
        if (p2) { p2.totalScore += diff1; p2.pointsPlayed += match.team1Score; }

        const p3 = court.players.find(p => p.name === match.team2Player1.name);
        if (p3) { p3.totalScore += diff2; p3.pointsPlayed += match.team2Score; }

        const p4 = court.players.find(p => p.name === match.team2Player2.name);
        if (p4) { p4.totalScore += diff2; p4.pointsPlayed += match.team2Score; }
      }
    });
  }
}

function shuffleArray(array) {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [array[i], array[j]] = [array[j], array[i]];
  }
  return array;
}

const COURT_SCHEDULES = {
  4: [
    { t1: [0, 1], t2: [2, 3] },
    { t1: [0, 2], t2: [1, 3] },
    { t1: [0, 3], t2: [1, 2] }
  ],
  5: [
    { t1: [0, 1], t2: [2, 3] },
    { t1: [0, 2], t2: [1, 4] },
    { t1: [0, 3], t2: [2, 4] },
    { t1: [0, 4], t2: [1, 3] },
    { t1: [1, 2], t2: [3, 4] }
  ],
  6: [
    { t1: [0, 1], t2: [2, 3] },
    { t1: [0, 2], t2: [1, 4] },
    { t1: [0, 3], t2: [1, 5] },
    { t1: [0, 4], t2: [2, 5] },
    { t1: [1, 3], t2: [4, 5] },
    { t1: [2, 4], t2: [3, 5] }
  ],
  7: [
    { t1: [2, 6], t2: [3, 5] },
    { t1: [0, 3], t2: [4, 5] },
    { t1: [0, 6], t2: [1, 4] },
    { t1: [1, 2], t2: [5, 6] },
    { t1: [2, 5], t2: [3, 4] },
    { t1: [0, 4], t2: [1, 6] },
    { t1: [0, 1], t2: [2, 3] }
  ],
  8: [
    { t1: [4, 7], t2: [5, 6] },
    { t1: [0, 4], t2: [3, 5] },
    { t1: [1, 7], t2: [2, 3] },
    { t1: [0, 5], t2: [6, 7] },
    { t1: [1, 2], t2: [3, 4] },
    { t1: [0, 7], t2: [1, 3] },
    { t1: [2, 6], t2: [4, 5] },
    { t1: [0, 2], t2: [1, 6] }
  ]
};

const permutationsCache = {};
function getPermutations(n) {
  if (permutationsCache[n]) return permutationsCache[n];
  const results = [];
  const arr = Array.from({ length: n }, (_, i) => i);

  function permute(temp, remaining) {
    if (remaining.length === 0) {
      results.push(temp);
      return;
    }
    for (let i = 0; i < remaining.length; i++) {
      permute([...temp, remaining[i]], remaining.filter((_, idx) => idx !== i));
    }
  }

  permute([], arr);
  permutationsCache[n] = results;
  return results;
}

function getPlayerRating(player) {
  if (!player || !player.name) return 2.50;
  const match = String(player.name).match(/\((\d+(?:\.\d+)?)\)\s*$/);
  return match ? parseFloat(match[1]) : 2.50;
}

function buildStage1History() {
  const opponentRepeats = {};
  const partnerRepeats = {};

  if (appState.stage1Courts) {
    appState.stage1Courts.forEach(court => {
      if (court.matches) {
        court.matches.forEach(match => {
          if (!match.team1Player1 || !match.team1Player2 || !match.team2Player1 || !match.team2Player2) return;
          const p1 = normalizePlayerKey(match.team1Player1.name) || match.team1Player1.name;
          const p2 = normalizePlayerKey(match.team1Player2.name) || match.team1Player2.name;
          const p3 = normalizePlayerKey(match.team2Player1.name) || match.team2Player1.name;
          const p4 = normalizePlayerKey(match.team2Player2.name) || match.team2Player2.name;

          const increment = (map, n1, n2) => {
            if (!Object.hasOwn(map, n1)) map[n1] = {};
            if (!Object.hasOwn(map, n2)) map[n2] = {};
            map[n1][n2] = (map[n1][n2] || 0) + 1;
            map[n2][n1] = (map[n2][n1] || 0) + 1;
          };

          // Partners
          increment(partnerRepeats, p1, p2);
          increment(partnerRepeats, p3, p4);

          // Opponents
          increment(opponentRepeats, p1, p3);
          increment(opponentRepeats, p1, p4);
          increment(opponentRepeats, p2, p3);
          increment(opponentRepeats, p2, p4);
        });
      }
    });
  }

  return { opponentRepeats, partnerRepeats };
}

function evaluatePermutation(P, players, schedule, history) {
  let imbalanceCost = 0;
  let repeatCost = 0;

  const { opponentRepeats, partnerRepeats } = history;

  schedule.forEach(match => {
    const p1 = players[P[match.t1[0]]];
    const p2 = players[P[match.t1[1]]];
    const p3 = players[P[match.t2[0]]];
    const p4 = players[P[match.t2[1]]];

    const r1 = getPlayerRating(p1);
    const r2 = getPlayerRating(p2);
    const r3 = getPlayerRating(p3);
    const r4 = getPlayerRating(p4);

    const team1Rating = r1 + r2;
    const team2Rating = r3 + r4;
    const diff = Math.abs(team1Rating - team2Rating);

    // Sum of squared differences for imbalance cost
    imbalanceCost += diff * diff;

    // Check repeat matchups from Stage 1
    const k1 = normalizePlayerKey(p1.name) || p1.name;
    const k2 = normalizePlayerKey(p2.name) || p2.name;
    const k3 = normalizePlayerKey(p3.name) || p3.name;
    const k4 = normalizePlayerKey(p4.name) || p4.name;

    const checkOpponents = (n1, n2) => {
      if (Object.hasOwn(opponentRepeats, n1) && Object.hasOwn(opponentRepeats[n1], n2)) {
        repeatCost += opponentRepeats[n1][n2] * 10.0;
      }
    };
    const checkPartners = (n1, n2) => {
      if (Object.hasOwn(partnerRepeats, n1) && Object.hasOwn(partnerRepeats[n1], n2)) {
        repeatCost += partnerRepeats[n1][n2] * 5.0;
      }
    };

    checkOpponents(k1, k3);
    checkOpponents(k1, k4);
    checkOpponents(k2, k3);
    checkOpponents(k2, k4);

    checkPartners(k1, k2);
    checkPartners(k3, k4);
  });

  return imbalanceCost + repeatCost;
}

function selectOptimalPermutation(players, history) {
  const n = players.length;
  const schedule = COURT_SCHEDULES[n];
  if (!schedule) return Array.from({ length: n }, (_, i) => i);

  const permutations = getPermutations(n);
  let minCost = Infinity;
  let bestPermutations = [];

  permutations.forEach(P => {
    const cost = evaluatePermutation(P, players, schedule, history);
    if (cost < minCost) {
      minCost = cost;
      bestPermutations = [P];
    } else if (Math.abs(cost - minCost) < 0.0001) {
      bestPermutations.push(P);
    }
  });

  const randomIndex = Math.floor(Math.random() * bestPermutations.length);
  return bestPermutations[randomIndex];
}

function generatePairingsForCourt(court) {
  court.matches = [];
  // Reset all players scores to 0 for a fresh start
  court.players.forEach(p => p.totalScore = 0);
  court.activeRound = 1;

  const n = court.players.length;
  if (n < 4 || n > 8) return; // Supported sizes are 4, 5, 6, 7, 8

  // Build Stage 1 history of repeat matchups
  const history = buildStage1History();

  // Find the optimal permutation of players
  const optimalP = selectOptimalPermutation(court.players, history);

  // Map the players to the optimal permutation
  const p = optimalP.map(idx => court.players[idx]);

  // Now build matches using the mapped players array `p`
  const schedule = COURT_SCHEDULES[n];
  schedule.forEach(match => {
    const p1 = p[match.t1[0]];
    const p2 = p[match.t1[1]];
    const p3 = p[match.t2[0]];
    const p4 = p[match.t2[1]];
    court.matches.push(new Match(p1, p2, p3, p4));
  });

  // Update the court's players array to match the optimized order
  court.players = p;
}

// ----------------------------------------------------
// INTEGER PARTITIONING ALGORITHM
// ----------------------------------------------------
function findOptimalPartition(playerCount, maxCourts = 6) {
  if (playerCount < 4 || playerCount > 48) return null; // Supported up to 6 courts * 8 players = 48

  const results = [];

  function backtrack(remaining, currentPartition) {
    if (remaining === 0) {
      if (currentPartition.length <= maxCourts) {
        results.push([...currentPartition]);
      }
      return;
    }
    if (currentPartition.length >= maxCourts) return;

    // Try sizes 8, 7, 6, 5, 4 (prefer larger group sizes first as possibilities)
    for (let size of [8, 7, 6, 5, 4]) {
      if (remaining >= size) {
        currentPartition.push(size);
        backtrack(remaining - size, currentPartition);
        currentPartition.pop();
      }
    }
  }

  backtrack(playerCount, []);

  if (results.length === 0) return null;

  // Sort partitions:
  // 1. Maximize number of groups/courts (parts length descending) to minimize byes
  // 2. Minimize spread difference (max - min ascending) to keep cohorts balanced
  // 3. Prefer larger min group size (descending) as a final tie-breaker
  results.sort((a, b) => {
    if (b.length !== a.length) {
      return b.length - a.length;
    }

    const diffA = Math.max(...a) - Math.min(...a);
    const diffB = Math.max(...b) - Math.min(...b);
    if (diffA !== diffB) {
      return diffA - diffB;
    }

    const minA = Math.min(...a);
    const minB = Math.min(...b);
    return minB - minA;
  });

  return results[0];
}

// ----------------------------------------------------
// INITIALIZATION AND ROUTER NAVIGATION
// ----------------------------------------------------

async function startApp() {
  // Initialize Entry State Cache for all 6 courts
  for (let i = 1; i <= 6; i++) {
    let initialNames = ['', '', '', ''];
    appState.entryState[i] = {
      names: initialNames,
      count: 4
    };
  }

  // Initialize Reserves Bench Staging Zone as empty
  appState.entryState.bench = {
    names: [],
    count: 0
  };


  // Set Admin Mode state (re-confirming if dynamic hash/params changed during parsing)
  appState.isAdmin = checkAdminMode();
  appState.currentView = appState.isAdmin ? 'court-setup' : 'user-landing';
  console.log("App loaded in", appState.isAdmin ? "ADMIN" : "USER", "mode");

  // Show correct initial screen immediately before network load
  navigateTo(appState.currentView);

  // Set up Event Listeners
  setupEventListeners();

  // Load & Sync from Firebase in Real-Time
  function subscribeToMixerUpdates() {
    if (unsubscribeMixer) {
      try {
        unsubscribeMixer();
      } catch (err) {
        console.error("Error unsubscribing:", err);
      }
    }
    clearTimeout(reconnectTimeout);

    updateSyncStatus('connecting');

    unsubscribeMixer = onSnapshot(mixerDocRef, (docSnap) => {
      lastSyncTime = Date.now();
      if (docSnap.exists()) {
        const data = docSnap.data();
        console.log("Real-time cloud update received!");

        // 1. Capture old state to dynamically advance the viewer
        const oldStage = appState.currentStage;
        const oldCourt = appState.courts ? appState.courts.find(c => c && c.courtNumber === appState.selectedCourtNumber) : null;
        const oldActiveRound = oldCourt ? oldCourt.activeRound : null;
        const wasViewingActive = oldActiveRound !== null && appState.viewingRound === oldActiveRound;

        // 2. Overwrite current state with database data
        appState.currentStage = data.currentStage || 1;
        appState.stage1Courts = data.stage1Courts || null;
        appState.draftingStyle = data.draftingStyle || 'snake';
        appState.seedingLogic = data.seedingLogic || 'score-based';
        appState.stage2ViewingQualifying = data.stage2ViewingQualifying || false;
        appState.stage2PreviewTiers = data.stage2PreviewTiers || [];

        if (data.courts) {
          appState.courts = data.courts;
        }
        if (data.entryState) {
          appState.entryState = data.entryState;
        }
        appState.avatars = data.avatars || {};
        appState.playerProfiles = data.playerProfiles || {};
        appState.reclubMeet = data.reclubMeet || null;

        // SELF-HEALING AUTOMATIC RE-SEED IN FINAL STAGE
        // Never overwrite entryState while Admin is configuring courts or drafting players
        if (appState.currentStage === 2 && appState.currentView !== 'court-setup' && appState.currentView !== 'player-entry') {
          const activeStage1Courts = (appState.stage1Courts || []).filter(c => c && c.isActive);
          const maxCourts = activeStage1Courts.length > 0 ? activeStage1Courts.length : 4;
          const currentActiveCourtsCount = appState.courts.filter(c => c && c.isActive).length;
          const hasAnyMatches = appState.courts.some(c => c && c.isActive && c.matches && c.matches.length > 0);
          if (hasAnyMatches && currentActiveCourtsCount > maxCourts) {
            console.log("Self-healing: Seeding mismatch detected. Automatically re-seeding to exactly " + maxCourts + " courts...");
            launchFinalStageAutomatically();
            return;
          }
        }

        // Determine navigation dynamically based on role and mixer activity
        const hasActiveMixer = appState.courts && appState.courts.some(c => c && c.isActive && c.matches && c.matches.length > 0);

        let targetView = appState.currentView || 'user-landing';
        if (appState.isAdmin) {
          // Only force admin navigation if they are just loading, or if tournament was reset
          if (!appState.currentView || appState.currentView === 'user-landing') {
            targetView = 'court-setup';
          } else if (!hasActiveMixer && appState.currentView !== 'court-setup' && appState.currentView !== 'player-entry') {
            targetView = 'court-setup';
          } else if (appState.currentView === 'dashboard') {
            targetView = 'court-setup'; // Admins use the player link to view dashboard
          }
        } else {
          // Players (User Mode) are automatically locked to active screens
          if (hasActiveMixer) {
            if (appState.currentView === 'global-leaderboard' || appState.currentView === 'overview') {
              targetView = appState.currentView;
            } else {
              targetView = 'dashboard';
            }
          } else {
            targetView = 'user-landing';
          }
        }

        // 3. Ensure selections are valid inside the active courts list and match activeRound changes
        const sourceCourts = (appState.currentStage === 2 && appState.stage2ViewingQualifying)
          ? appState.stage1Courts
          : appState.courts;

        const activeCourts = sourceCourts ? sourceCourts.filter(c => c && c.isActive) : [];
        if (activeCourts.length > 0) {
          const stageChanged = oldStage !== appState.currentStage;

          // If the selected court is no longer active, select the first active court and its activeRound
          if (!activeCourts.some(c => c && c.courtNumber === appState.selectedCourtNumber)) {
            appState.selectedCourtNumber = activeCourts[0].courtNumber;
            appState.viewingRound = activeCourts[0].activeRound;
          } else {
            const currentCourt = activeCourts.find(c => c && c.courtNumber === appState.selectedCourtNumber);
            if (currentCourt) {
              if (stageChanged ||
                  oldActiveRound === null ||
                  wasViewingActive ||
                  (currentCourt.matches && appState.viewingRound > currentCourt.matches.length)) {
                appState.viewingRound = currentCourt.activeRound;
              }
            }
          }
        }

        if (appState.currentView !== targetView) {
          navigateTo(targetView);
        }

        updateSyncStatus('saved');
      } else {
        console.log("No existing mixer in Cloud. Ready for new setup.");
        updateSyncStatus('new');
        const targetView = appState.isAdmin ? 'court-setup' : 'user-landing';
        if (appState.currentView !== targetView) {
          navigateTo(targetView);
        }
      }

      // Trigger render
      render();
    }, (error) => {
      console.error("Firebase real-time sync failed, retrying in 5 seconds...", error);
      updateSyncStatus('error');
      render();
      reconnectTimeout = setTimeout(subscribeToMixerUpdates, 5000);
    });
  }

  // Initial subscription
  subscribeToMixerUpdates();

  // Re-subscribe when returning online or switching back to the tab
  window.addEventListener('online', () => {
    console.log("Device back online, re-subscribing...");
    subscribeToMixerUpdates();
  });

  document.addEventListener('visibilitychange', () => {
    // Only force reconnect if visibility changes to visible, and we haven't synced in the last 3 seconds
    if (document.visibilityState === 'visible' && Date.now() - lastSyncTime > 3000) {
      console.log("App active/visible, refreshing Firestore subscription...");
      subscribeToMixerUpdates();
    }
  });
}

// Robust execution listener that runs under HMR, deferred load, and normal DOM parsing
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startApp);
} else {
  // Execute immediately if DOM is already interactive or complete
  startApp();
}

function navigateTo(viewName) {
  // Save state to cloud when navigating away from edit screens to commit any unsaved text inputs (like court or player names)
  if (appState.isAdmin && appState.currentView !== viewName && (appState.currentView === 'court-setup' || appState.currentView === 'player-entry')) {
    saveStateToCloud();
  }

  if (appState.currentView !== viewName) {
    editingPlayerKey = null;
  }
  appState.currentView = viewName;

  // Hide all screens
  const screens = ['view-user-landing', 'view-court-setup', 'view-player-entry', 'view-dashboard', 'view-stage2-review', 'view-admin-success', 'view-global-leaderboard', 'view-overview'];
  screens.forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.add('view-hidden');
  });

  // Show active screen
  let activeId = '';
  if (viewName === 'user-landing') activeId = 'view-user-landing';
  else if (viewName === 'court-setup') activeId = 'view-court-setup';
  else if (viewName === 'player-entry') activeId = 'view-player-entry';
  else if (viewName === 'dashboard') activeId = 'view-dashboard';
  else if (viewName === 'stage2-review') activeId = 'view-stage2-review';
  else if (viewName === 'admin-success') activeId = 'view-admin-success';
  else if (viewName === 'global-leaderboard') activeId = 'view-global-leaderboard';
  else if (viewName === 'overview') activeId = 'view-overview';

  const activeEl = document.getElementById(activeId);
  if (activeEl) activeEl.classList.remove('view-hidden');

  render();
}

// ----------------------------------------------------
// DOM RENDERING PIPELINES
// ----------------------------------------------------

function render() {
  // Hide Top Navigation App Bar on the dashboard screen to reclaim vertical space
  const appBar = document.querySelector('header.app-bar');
  if (appBar) {
    if (appState.currentView === 'dashboard' || appState.currentView === 'overview') {
      appBar.style.display = 'none';
    } else {
      appBar.style.display = 'flex';
    }
  }

  // Recalculate scores for all courts dynamically to ensure 100% synchronization on render
  if (appState.courts) {
    appState.courts.forEach(recalculateScoresForCourt);
  }
  if (appState.stage1Courts) {
    appState.stage1Courts.forEach(recalculateScoresForCourt);
  }

  const sourceCourts = (appState.currentStage === 2 && appState.stage2ViewingQualifying)
    ? appState.stage1Courts
    : appState.courts;

  const activeCourts = sourceCourts ? sourceCourts.filter(c => c.isActive) : [];

  // 1. App Bar Updates
  const backBtn = document.getElementById('app-back-btn');
  const barTitle = document.getElementById('app-bar-title');
  const cloudSaveBtn = document.getElementById('btn-cloud-save');
  const syncStatusEl = document.getElementById('cloud-sync-status');

  // Determine if back button and cloud save should be visible based on role and view
  if (!appState.isAdmin) {
    // User Mode (Player) has back button and save button always hidden
    if (backBtn) backBtn.style.visibility = 'hidden';
    if (cloudSaveBtn) cloudSaveBtn.style.display = 'none';
    if (syncStatusEl) syncStatusEl.style.display = 'inline-flex'; // Reassure sync is active
    barTitle.textContent = appState.currentView === 'user-landing'
      ? 'Life Journey Pickleball'
      : '';
  } else {
    // Admin Mode behavior
    if (appState.currentView === 'court-setup') {
      if (backBtn) backBtn.style.visibility = 'hidden';
      barTitle.textContent = 'Life Journey Pickleball';
      if (cloudSaveBtn) cloudSaveBtn.style.display = 'none';
      if (syncStatusEl) syncStatusEl.style.display = 'none';
    } else if (appState.currentView === 'player-entry') {
      if (backBtn) backBtn.style.visibility = 'visible';
      barTitle.textContent = 'Life Journey Pickleball';
      if (cloudSaveBtn) cloudSaveBtn.style.display = 'inline-flex';
      if (syncStatusEl) syncStatusEl.style.display = 'inline-flex';
    } else if (appState.currentView === 'dashboard') {
      if (backBtn) backBtn.style.visibility = 'visible';
      barTitle.textContent = '';
      if (cloudSaveBtn) cloudSaveBtn.style.display = 'inline-flex';
      if (syncStatusEl) syncStatusEl.style.display = 'inline-flex';
    } else if (appState.currentView === 'stage2-review') {
      if (backBtn) backBtn.style.visibility = 'visible';
      barTitle.textContent = 'Seeding Preview';
      if (cloudSaveBtn) cloudSaveBtn.style.display = 'none';
      if (syncStatusEl) syncStatusEl.style.display = 'none';
    } else if (appState.currentView === 'admin-success') {
      if (backBtn) backBtn.style.visibility = 'hidden';
      barTitle.textContent = '';
      if (cloudSaveBtn) cloudSaveBtn.style.display = 'none';
      if (syncStatusEl) syncStatusEl.style.display = 'inline-flex';
    }
  }

  // 2. Render Screen Specific views
  if (appState.currentView === 'user-landing') {
    // Nothing special to render dynamically for landing standby view
  } else if (appState.currentView === 'court-setup') {
    renderCourtSetup();
  } else if (appState.currentView === 'player-entry') {
    renderPlayerEntry(activeCourts);
  } else if (appState.currentView === 'dashboard') {
    renderDashboard(activeCourts);
  } else if (appState.currentView === 'stage2-review') {
    renderStage2Review();
  } else if (appState.currentView === 'admin-success') {
    renderAdminSuccess();
  } else if (appState.currentView === 'global-leaderboard') {
    renderGlobalLeaderboard(sourceCourts);
  } else if (appState.currentView === 'overview') {
    renderOverview();
  }

  // 3. Render Modal if open
  renderScoreModal();

  // 4. Toggle premium bottom navigation visibility & active tab states
  const bottomNav = document.querySelector('.bottom-nav');
  if (bottomNav) {
    const shouldShow = (appState.currentView === 'dashboard' || appState.currentView === 'global-leaderboard' || appState.currentView === 'overview') && !appState.modal.open;
    bottomNav.style.display = shouldShow ? 'flex' : 'none';

    if (shouldShow) {
      const btnRound1 = document.getElementById('nav-round1');
      const btnRound2 = document.getElementById('nav-round2');
      const btnLeaderboard = document.getElementById('nav-leaderboard');
      const btnOverview = document.getElementById('nav-overview');
      const btnSetup = document.getElementById('nav-setup');

      const isLeaderboardActive = appState.currentView === 'global-leaderboard';
      const isOverviewActive = appState.currentView === 'overview';
      const isRound1Active = !isLeaderboardActive && !isOverviewActive && (appState.currentStage === 1 || (appState.currentStage === 2 && appState.stage2ViewingQualifying));
      const isRound2Active = !isLeaderboardActive && !isOverviewActive && !isRound1Active;

      if (btnRound1) btnRound1.classList.toggle('active', isRound1Active);
      if (btnRound2) btnRound2.classList.toggle('active', isRound2Active);
      if (btnLeaderboard) btnLeaderboard.classList.toggle('active', isLeaderboardActive);
      if (btnOverview) btnOverview.classList.toggle('active', isOverviewActive);

      if (btnSetup) {
        btnSetup.style.display = appState.isAdmin ? 'flex' : 'none';
        btnSetup.classList.remove('active');
      }
    }
  }
}

// --- SCREEN 1: COURT SETUP RENDER ---
function renderCourtSetup() {
  const container = document.getElementById('court-list-container');
  container.innerHTML = '';

  appState.courts.forEach(court => {
    const courtNumber = court.courtNumber;
    const isActive = court.isActive;

    const card = document.createElement('div');
    card.className = `card court-card ${isActive ? 'active' : ''}`;
    card.setAttribute('data-court-number', courtNumber);

    card.innerHTML = `
      <div class="court-card-header">
        <div class="court-title-area">
          <span class="material-symbols-outlined">grid_view</span>
          <div class="court-name-wrapper">
            <span class="court-name-text">${escapeHtmlText(court.courtName || `Court ${courtNumber}`)}</span>
            <button class="court-name-edit-btn" aria-label="Edit court name">
              <span class="material-symbols-outlined" style="font-size: 16px;">edit</span>
            </button>
          </div>
        </div>
        <label class="switch">
          <input type="checkbox" class="court-toggle" ${isActive ? 'checked' : ''}>
          <span class="slider"></span>
        </label>
      </div>
      ${isActive ? `
        <button class="add-players-btn neon-glow-active">
          <span class="material-symbols-outlined">person_add</span>
          Add Players
        </button>
      ` : ''}
    `;

    // Switch Toggles listener
    const toggle = card.querySelector('.court-toggle');
    if (toggle) {
      toggle.addEventListener('change', () => {
        const activeCourt = appState.courts.find(c => c.courtNumber === courtNumber);
        if (activeCourt) {
          activeCourt.isActive = toggle.checked;
        }
        saveStateToCloud(); // Save instantly to Cloud to sync all views and prevent race conditions!
        render();
      });
    }

    // Court Name Edit Button listener
    const editBtn = card.querySelector('.court-name-edit-btn');
    if (editBtn) {
      editBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        showCourtNameModal(courtNumber);
      });
    }

    // Add players button listener
    if (isActive) {
      const btn = card.querySelector('.add-players-btn');
      if (btn) {
        btn.addEventListener('click', () => {
          // Select this court as the active input court
          appState.selectedCourtNumber = courtNumber;
          navigateTo('player-entry');
        });
      }
    }

    container.appendChild(card);
  });

  // Dynamic UI state based on active mixer
  const hasActiveMixer = (appState.courts && appState.courts.some(c => c.isActive && c.matches && c.matches.length > 0)) || appState.currentStage > 1;
  const title = document.getElementById('setup-title');
  const subtitle = document.getElementById('setup-subtitle');
  const warningBanner = document.getElementById('setup-active-warning');
  const resumeBtn = document.getElementById('btn-resume-dashboard');
  const historyZone = document.getElementById('setup-history-zone');

  if (hasActiveMixer) {
    if (title) title.textContent = 'Tournament Settings';
    if (subtitle) subtitle.textContent = 'Modify active courts or players. Warning: Editing active courts may require match regeneration.';
    if (warningBanner) warningBanner.style.display = 'flex';
    if (resumeBtn) resumeBtn.style.display = 'flex';
    if (historyZone) historyZone.style.display = 'block';
  } else {
    if (title) title.textContent = 'New Mixer Setup';
    if (subtitle) subtitle.textContent = 'Select the courts available for this tournament block. Add designated players if required.';
    if (warningBanner) warningBanner.style.display = 'none';
    if (resumeBtn) resumeBtn.style.display = 'none';
    if (historyZone) historyZone.style.display = 'none';
  }

  // Next button activation & label
  const hasActive = appState.courts.some(c => c.isActive);
  const nextBtn = document.getElementById('setup-next-btn');
  if (nextBtn) {
    nextBtn.disabled = !hasActive;
    nextBtn.innerHTML = hasActiveMixer
      ? `Edit Players & Regenerate <span class="material-symbols-outlined">refresh</span>`
      : `Next: Enter Players <span class="material-symbols-outlined">arrow_forward</span>`;
  }

  const btnSeedingScore = document.getElementById('btn-seeding-score');
  const btnSeedingRank = document.getElementById('btn-seeding-rank');
  const seedingLogicDesc = document.getElementById('seeding-logic-desc');
  if (btnSeedingScore && btnSeedingRank && seedingLogicDesc) {
    const isScore = appState.seedingLogic === 'score-based';
    btnSeedingScore.classList.toggle('active', isScore);
    btnSeedingRank.classList.toggle('active', !isScore);

    if (isScore) {
      seedingLogicDesc.innerHTML = `<strong>Score-Based</strong>: Sorts players strictly by Round 1 score differential (highest to lowest), promoting the absolute top scorers to the highest tier.`;
    } else {
      seedingLogicDesc.innerHTML = `<strong>Rank-Based</strong>: Sorts players by their Court Rank (1st place, then 2nd place, etc.), then by score. Top finishers of each court always seed higher than lower ranks.`;
    }
  }
}

// Helper to find the best player name match in a court (with fuzzy/DUPR fallback)
function findBestPlayerMatch(court, searchName) {
  if (!court.players || court.players.length === 0) return null;
  
  const target = searchName.trim().toLowerCase();
  const stripDupr = (name) => name.replace(/\s*\(\d+(?:\.\d+)?\)/g, '').trim().toLowerCase();
  const targetStripped = stripDupr(searchName);
  
  const getDuprString = (name) => {
    const m = name.match(/\((\d+(?:\.\d+)?)\)/);
    return m ? m[1] : null;
  };
  const targetDupr = getDuprString(searchName);
  
  // 1. Try exact match (case insensitive)
  let match = court.players.find(p => p.name.trim().toLowerCase() === target);
  if (match) return match;
  
  // 2. Try matching without DUPR rating exactly (e.g. "Chin Say Leong" vs "Chin Say Leong (2.529)")
  match = court.players.find(p => stripDupr(p.name) === targetStripped);
  if (match) return match;
  
  // 3. Try substring match but require DUPR rating match if both have it
  match = court.players.find(p => {
    const pStripped = stripDupr(p.name);
    const pDupr = getDuprString(p.name);
    
    const isSubstring = pStripped.includes(targetStripped) || targetStripped.includes(pStripped);
    if (isSubstring) {
      if (targetDupr && pDupr) {
        return targetDupr === pDupr; // Require DUPR to match if both specified it
      }
      return true;
    }
    return false;
  });
  if (match) return match;
  
  return null;
}

// Helper to propagate player name changes dynamically to live tournament players and matches
function propagatePlayerNameChange(courtNumber, oldName, newName) {
  if (!oldName || !newName) return;
  const targetOld = oldName.trim();
  const targetNew = newName.trim();
  if (targetOld === targetNew || targetOld === '') return;

  const updateList = (courtsList) => {
    if (!courtsList) return;
    courtsList.forEach(court => {
      // Find the player in this court using fuzzy matching
      const playerObj = findBestPlayerMatch(court, targetOld);
      if (playerObj) {
        const actualOldName = playerObj.name; // Keep the actual old name from the live game
        playerObj.name = targetNew;
        
        // Update in matches using the actual old name
        if (court.matches) {
          court.matches.forEach(match => {
            if (match.team1Player1 && match.team1Player1.name === actualOldName) match.team1Player1.name = targetNew;
            if (match.team1Player2 && match.team1Player2.name === actualOldName) match.team1Player2.name = targetNew;
            if (match.team2Player1 && match.team2Player1.name === actualOldName) match.team2Player1.name = targetNew;
            if (match.team2Player2 && match.team2Player2.name === actualOldName) match.team2Player2.name = targetNew;
          });
        }
      }
    });
  };

  const oldKey = normalizePlayerKey(targetOld);
  const newKey = normalizePlayerKey(targetNew);
  if (oldKey && newKey && oldKey !== newKey) {
    const existingAvatar = getPlayerAvatarUrl(targetOld);
    if (existingAvatar && !getPlayerAvatarUrl(targetNew)) {
      if (!appState.avatars) appState.avatars = {};
      appState.avatars[newKey] = existingAvatar;
      const oldClean = getCleanPlayerName(targetOld);
      if (Object.hasOwn(appState.avatars, oldKey)) delete appState.avatars[oldKey];
      if (oldClean && Object.hasOwn(appState.avatars, oldClean)) delete appState.avatars[oldClean];
    }
    const existingProf = getPlayerProfile(targetOld);
    if (existingProf && !getPlayerProfile(targetNew)) {
      if (!appState.playerProfiles) appState.playerProfiles = {};
      appState.playerProfiles[newKey] = existingProf;
      const oldClean = getCleanPlayerName(targetOld);
      if (Object.hasOwn(appState.playerProfiles, oldKey)) delete appState.playerProfiles[oldKey];
      if (oldClean && Object.hasOwn(appState.playerProfiles, oldClean)) delete appState.playerProfiles[oldClean];
    }
  }

  updateList(appState.courts);
  updateList(appState.stage1Courts);
}

// --- SCREEN 2: PLAYER ENTRY RENDER ---
let listToFocus = null;

function renderPlayerEntry(activeCourts) {
  const container = document.getElementById('player-board-container');
  if (!container) return;
  container.innerHTML = '';

  // Defensive: Ensure appState.entryState exists
  if (!appState.entryState) {
    appState.entryState = {};
  }

  // 1. Render Court Columns
  activeCourts.forEach(court => {
    const courtNumber = court.courtNumber;
    const col = document.createElement('div');
    col.className = 'board-column';
    col.setAttribute('data-list-id', courtNumber.toString());

    // Defensive: Get court entry and ensure names exists
    let entry = appState.entryState[courtNumber];
    if (!entry) {
      entry = { names: [], count: 4 };
      appState.entryState[courtNumber] = entry;
    }
    if (!entry.names) {
      entry.names = [];
    }
    const filledCount = entry.names.filter(n => n && n.trim() !== '').length;

    // Capacity validation badge styling
    let badgeText = `${filledCount}/8 Players`;
    let badgeClass = 'valid';

    if (filledCount < 4) {
      badgeText = `Needs 4-8 Players`;
      badgeClass = 'invalid';
    } else if (filledCount === 8) {
      badgeText = `8/8 (Full)`;
      badgeClass = 'valid';
    }

    const avgDupr = getCourtAverageDUPR(entry.names);
    const avgBadgeHtml = avgDupr > 0
      ? `<span class="avg-dupr-badge" style="font-size: 11px; font-weight: 600; font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', sans-serif; color: var(--neon); background: rgba(255, 214, 10, 0.1); border: 1px solid rgba(255, 214, 10, 0.35); padding: 2px 8px; border-radius: 6px; box-shadow: 0 0 10px rgba(255, 214, 10, 0.15); display: inline-flex; align-items: center; gap: 4px; margin-left: 8px;">Avg: ${avgDupr.toFixed(2)}</span>`
      : '';

    const colHeader = document.createElement('div');
    colHeader.className = 'board-column-header';
    colHeader.innerHTML = `
      <div class="board-column-title" style="display: flex; align-items: center;">
        <span class="material-symbols-outlined">grid_view</span>
        <span>${escapeHtmlText(court.courtName || `Court ${courtNumber}`)}</span>
        ${avgBadgeHtml}
      </div>
      <span class="capacity-badge ${badgeClass}">${badgeText}</span>
    `;
    col.appendChild(colHeader);

    const dragList = document.createElement('div');
    dragList.className = 'player-drag-list';
    dragList.setAttribute('data-list-id', courtNumber.toString());

    entry.names.forEach((name, idx) => {
      const item = document.createElement('div');
      item.className = 'player-drag-item';
      item.setAttribute('data-index', idx.toString());

      const isEditing = editingPlayerKey === `${courtNumber}-${idx}`;

      if (isEditing) {
        item.innerHTML = `
          <span class="material-symbols-outlined drag-handle">drag_indicator</span>
          <input type="text" placeholder="Player Name" class="player-drag-input" value="${escapeHtmlText(name || '')}" data-idx="${idx}">
          <button class="save-player-btn" aria-label="Save player">
            <span class="material-symbols-outlined" style="font-size: 18px;">check</span>
          </button>
          <button class="cancel-player-btn" aria-label="Cancel editing">
            <span class="material-symbols-outlined" style="font-size: 18px;">close</span>
          </button>
        `;

        const input = item.querySelector('.player-drag-input');
        if (input) {
          setTimeout(() => {
            input.focus();
            if (input.value) {
              input.select();
            }
          }, 50);

          input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              saveEdit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              cancelEdit();
            }
          });
        }

        const saveEdit = () => {
          const newName = input.value.trim();
          const oldName = name;

          const currentEntry = appState.entryState[courtNumber];
          if (currentEntry && currentEntry.names) {
            if (newName) {
              currentEntry.names[idx] = newName;
              propagatePlayerNameChange(courtNumber, oldName, newName);
            } else {
              currentEntry.names.splice(idx, 1);
            }
            currentEntry.count = currentEntry.names.length;
          }

          editingPlayerKey = null;
          renderPlayerEntry(activeCourts);
          saveStateToCloud();
        };

        const cancelEdit = () => {
          const currentEntry = appState.entryState[courtNumber];
          if (currentEntry && currentEntry.names && !name) {
            currentEntry.names.splice(idx, 1);
            currentEntry.count = currentEntry.names.length;
          }
          editingPlayerKey = null;
          renderPlayerEntry(activeCourts);
        };

        const saveBtn = item.querySelector('.save-player-btn');
        if (saveBtn) saveBtn.addEventListener('click', saveEdit);

        const cancelBtn = item.querySelector('.cancel-player-btn');
        if (cancelBtn) cancelBtn.addEventListener('click', cancelEdit);

      } else {
        const entryAvatarHtml = renderEntryPlayerAvatar(name || '');
        item.innerHTML = `
          <span class="material-symbols-outlined drag-handle">drag_indicator</span>
          ${entryAvatarHtml}
          <span class="player-display-name">${escapeHtmlText(name || 'New Player')}</span>
          <button class="edit-player-btn" aria-label="Edit player">
            <span class="material-symbols-outlined" style="font-size: 18px;">edit</span>
          </button>
          <button class="delete-player-btn" aria-label="Delete player">
            <span class="material-symbols-outlined" style="font-size: 18px;">close</span>
          </button>
        `;

        const editBtn = item.querySelector('.edit-player-btn');
        if (editBtn) {
          editBtn.addEventListener('click', () => {
            editingPlayerKey = `${courtNumber}-${idx}`;
            renderPlayerEntry(activeCourts);
          });
        }

        const deleteBtn = item.querySelector('.delete-player-btn');
        if (deleteBtn) {
          deleteBtn.addEventListener('click', () => {
            const currentEntry = appState.entryState[courtNumber];
            if (currentEntry && currentEntry.names) {
              currentEntry.names.splice(idx, 1);
            }
            editingPlayerKey = null;
            renderPlayerEntry(activeCourts);
            saveStateToCloud();
          });
        }
      }

      dragList.appendChild(item);
    });

    col.appendChild(dragList);

    // Inline + Add Player button at bottom of court list (max 8 players)
    if (entry.names.length < 8) {
      const addBtn = document.createElement('button');
      addBtn.className = 'inline-add-player-btn';
      addBtn.innerHTML = `<span class="material-symbols-outlined" style="font-size: 16px;">add</span> Add Player`;
      addBtn.addEventListener('click', () => {
        const currentEntry = appState.entryState[courtNumber];
        if (currentEntry) {
          if (!currentEntry.names) currentEntry.names = [];
          currentEntry.names.push('');
          editingPlayerKey = `${courtNumber}-${currentEntry.names.length - 1}`;
        }
        renderPlayerEntry(activeCourts);
      });
      col.appendChild(addBtn);
    }

    container.appendChild(col);
  });

  // 2. Render Reserves Bench column when players are on the bench (overflow or latecomers)
  const benchEntry = appState.entryState.bench;
  if (benchEntry && Array.isArray(benchEntry.names) && benchEntry.names.length > 0) {
    const benchCol = document.createElement('div');
    benchCol.className = 'board-column bench-column';
    benchCol.setAttribute('data-list-id', 'bench');

    const benchHeader = document.createElement('div');
    benchHeader.className = 'board-column-header';
    benchHeader.innerHTML = `
      <div class="board-column-title" style="display: flex; align-items: center;">
        <span class="material-symbols-outlined">event_seat</span>
        <span>Reserves Bench</span>
      </div>
      <span class="capacity-badge bench">${benchEntry.names.length} Waiting</span>
    `;
    benchCol.appendChild(benchHeader);

    const benchDragList = document.createElement('div');
    benchDragList.className = 'player-drag-list';
    benchDragList.setAttribute('data-list-id', 'bench');

    benchEntry.names.forEach((name, idx) => {
      const item = document.createElement('div');
      item.className = 'player-drag-item';
      item.setAttribute('data-index', idx.toString());

      const isEditing = editingPlayerKey === `bench-${idx}`;
      if (isEditing) {
        item.innerHTML = `
          <span class="material-symbols-outlined drag-handle">drag_indicator</span>
          <input type="text" placeholder="Player Name" class="player-drag-input" value="${escapeHtmlText(name || '')}" data-idx="${idx}">
          <button class="save-player-btn" aria-label="Save player">
            <span class="material-symbols-outlined" style="font-size: 18px;">check</span>
          </button>
          <button class="cancel-player-btn" aria-label="Cancel editing">
            <span class="material-symbols-outlined" style="font-size: 18px;">close</span>
          </button>
        `;
        const input = item.querySelector('.player-drag-input');
        const saveEdit = () => {
          const newName = input.value.trim();
          const oldName = name;
          if (newName) {
            appState.entryState.bench.names[idx] = newName;
            propagatePlayerNameChange('bench', oldName, newName);
          } else {
            appState.entryState.bench.names.splice(idx, 1);
          }
          appState.entryState.bench.count = appState.entryState.bench.names.length;
          editingPlayerKey = null;
          renderPlayerEntry(activeCourts);
          saveStateToCloud();
        };
        const cancelEdit = () => {
          editingPlayerKey = null;
          renderPlayerEntry(activeCourts);
        };
        if (input) {
          setTimeout(() => { input.focus(); if (input.value) input.select(); }, 50);
          input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); saveEdit(); }
            else if (e.key === 'Escape') { e.preventDefault(); cancelEdit(); }
          });
        }
        const saveBtn = item.querySelector('.save-player-btn');
        if (saveBtn) saveBtn.addEventListener('click', saveEdit);
        const cancelBtn = item.querySelector('.cancel-player-btn');
        if (cancelBtn) cancelBtn.addEventListener('click', cancelEdit);
      } else {
        const entryAvatarHtml = renderEntryPlayerAvatar(name || '');
        item.innerHTML = `
          <span class="material-symbols-outlined drag-handle">drag_indicator</span>
          ${entryAvatarHtml}
          <span class="player-display-name">${escapeHtmlText(name || 'Reserve Player')}</span>
          <button class="edit-player-btn" aria-label="Edit player">
            <span class="material-symbols-outlined" style="font-size: 18px;">edit</span>
          </button>
          <button class="delete-player-btn" aria-label="Delete player">
            <span class="material-symbols-outlined" style="font-size: 18px;">close</span>
          </button>
        `;
        const editBtn = item.querySelector('.edit-player-btn');
        if (editBtn) {
          editBtn.addEventListener('click', () => {
            editingPlayerKey = `bench-${idx}`;
            renderPlayerEntry(activeCourts);
          });
        }
        const deleteBtn = item.querySelector('.delete-player-btn');
        if (deleteBtn) {
          deleteBtn.addEventListener('click', () => {
            appState.entryState.bench.names.splice(idx, 1);
            appState.entryState.bench.count = appState.entryState.bench.names.length;
            renderPlayerEntry(activeCourts);
            saveStateToCloud();
          });
        }
      }
      benchDragList.appendChild(item);
    });

    benchCol.appendChild(benchDragList);
    container.appendChild(benchCol);
  }

  // 4. Initialize PointerEvent Drag & Drop
  initDragAndDrop(activeCourts);

  // 5. Update validation button state
  validateEntryGeneration(activeCourts);
}

function validateEntryGeneration(activeCourts) {
  let allValid = true;

  for (let court of activeCourts) {
    const entry = appState.entryState[court.courtNumber];
    if (!entry) {
      allValid = false;
      break;
    }
    const filledCount = entry.names.filter(n => n.trim() !== '').length;
    // Each active court must have 4, 5, 6, 7, or 8 players to generate pairings
    if (filledCount < 4 || filledCount > 8) {
      allValid = false;
      break;
    }
  }

  const generateBtn = document.getElementById('entry-generate-btn');
  if (generateBtn) {
    generateBtn.disabled = !allValid;
  }
}

function initDragAndDrop(activeCourts) {
  const handles = document.querySelectorAll('.drag-handle');

  handles.forEach(handle => {
    // Prevent default touch gestures so it doesn't scroll the screen while dragging
    handle.style.touchAction = 'none';

    handle.addEventListener('pointerdown', (e) => {
      // Only drag on left click
      if (e.button !== 0) return;

      const item = handle.closest('.player-drag-item');
      if (!item) return;

      const sourceListEl = item.closest('.player-drag-list');
      if (!sourceListEl) return;

      const sourceListId = sourceListEl.getAttribute('data-list-id');
      const sourceIndex = parseInt(item.getAttribute('data-index'), 10);
      if (!appState.entryState) appState.entryState = {};
      const entry = appState.entryState[sourceListId] || { names: [] };
      if (!entry.names) entry.names = [];
      const playerName = entry.names[sourceIndex] || '';

      // Prevent focus or text selection issues while dragging
      e.preventDefault();

      // Capture the pointer
      handle.setPointerCapture(e.pointerId);

      // Record coordinates and bounding boxes
      const startX = e.clientX;
      const startY = e.clientY;
      const itemRect = item.getBoundingClientRect();

      // Add dragging style to source item
      item.classList.add('is-dragging');

      // Create beautiful floating Drag Ghost
      const ghost = document.createElement('div');
      ghost.className = 'drag-ghost';
      ghost.style.width = `${itemRect.width}px`;
      ghost.style.height = `${itemRect.height}px`;
      ghost.style.left = `${itemRect.left}px`;
      ghost.style.top = `${itemRect.top}px`;
      ghost.innerHTML = `
        <span class="material-symbols-outlined drag-handle">drag_indicator</span>
        <span>${escapeHtmlText(playerName || 'New Player')}</span>
      `;
      document.body.appendChild(ghost);

      // Create or locate Drop Indicator Line
      let dropIndicator = document.querySelector('.drop-indicator');
      if (!dropIndicator) {
        dropIndicator = document.createElement('div');
        dropIndicator.className = 'drop-indicator';
      }

      let currentTargetList = null;
      let currentTargetColumn = null;

      const onPointerMove = (moveEv) => {
        const dx = moveEv.clientX - startX;
        const dy = moveEv.clientY - startY;

        // Position the ghost dynamically to follow pointer
        ghost.style.left = `${itemRect.left + dx}px`;
        ghost.style.top = `${itemRect.top + dy}px`;

        // Check which board column the pointer is currently hovering over
        let hoveredCol = null;
        const cols = document.querySelectorAll('.board-column');

        cols.forEach(col => {
          const rect = col.getBoundingClientRect();
          if (moveEv.clientX >= rect.left && moveEv.clientX <= rect.right &&
            moveEv.clientY >= rect.top && moveEv.clientY <= rect.bottom) {
            hoveredCol = col;
          }
        });

        // Clean up hover classes
        cols.forEach(col => col.classList.remove('active-drop-target'));

        if (hoveredCol) {
          currentTargetColumn = hoveredCol;
          currentTargetList = hoveredCol.querySelector('.player-drag-list');
          const targetListId = currentTargetList.getAttribute('data-list-id');

          // Enforce max 8 player slots on courts, unlimited on reserves bench
          const targetCapacity = targetListId === 'bench' ? Infinity : 8;
          const targetNames = appState.entryState[targetListId].names;
          const currentCount = targetNames.length;

          // Check if dragging from another list would overflow target capacity
          if (sourceListId !== targetListId && currentCount >= targetCapacity) {
            // Court is full, block dropping!
            currentTargetColumn.classList.remove('active-drop-target');
            if (dropIndicator.parentNode) dropIndicator.remove();
            return;
          }

          currentTargetColumn.classList.add('active-drop-target');

          // Find the insertion point (which sibling index inside list)
          const siblingItems = [...currentTargetList.querySelectorAll('.player-drag-item:not(.is-dragging)')];

          let nextSibling = siblingItems.find(sibling => {
            const siblingRect = sibling.getBoundingClientRect();
            return moveEv.clientY < siblingRect.top + siblingRect.height / 2;
          });

          if (nextSibling) {
            currentTargetList.insertBefore(dropIndicator, nextSibling);
          } else {
            currentTargetList.appendChild(dropIndicator);
          }
        } else {
          // Off-screen or not hovering over a drop board
          if (dropIndicator.parentNode) dropIndicator.remove();
          currentTargetList = null;
          currentTargetColumn = null;
        }
      };

      const onPointerUp = (upEv) => {
        // Clean up events
        handle.releasePointerCapture(upEv.pointerId);
        handle.removeEventListener('pointermove', onPointerMove);
        handle.removeEventListener('pointerup', onPointerUp);

        item.classList.remove('is-dragging');
        ghost.remove();

        document.querySelectorAll('.board-column').forEach(col => {
          col.classList.remove('active-drop-target');
        });

        // If dropped successfully inside a valid list insert slot
        if (currentTargetList && dropIndicator.parentNode) {
          const targetListId = currentTargetList.getAttribute('data-list-id');

          // Calculate drop placement index inside DOM children list
          const children = Array.from(currentTargetList.children);
          let finalIndex = children.indexOf(dropIndicator);

          dropIndicator.remove();

          // Mutate the app state (with defensive checks)
          if (!appState.entryState) appState.entryState = {};

          const sourceEntry = appState.entryState[sourceListId];
          if (!sourceEntry) return;
          if (!sourceEntry.names) sourceEntry.names = [];
          const sourceArray = sourceEntry.names;

          const targetEntry = appState.entryState[targetListId];
          if (!targetEntry) return;
          if (!targetEntry.names) targetEntry.names = [];
          const targetArray = targetEntry.names;

          // Remove from source array
          const [movedName] = sourceArray.splice(sourceIndex, 1);

          // If inserting into target array (compensating for the deletion index if in same array)
          let adjustedIndex = finalIndex;
          if (sourceListId === targetListId && finalIndex > sourceIndex) {
            adjustedIndex = finalIndex - 1;
          }

          // Insert into target list array
          targetArray.splice(adjustedIndex, 0, movedName);

          // Keep source & target counts (including bench.count) in sync
          sourceEntry.count = sourceArray.length;
          targetEntry.count = targetArray.length;

          // Reset editing key on drag and drop reordering
          editingPlayerKey = null;

          // Trigger rendering update
          renderPlayerEntry(activeCourts);
          saveStateToCloud(); // Save dynamically to cloud!
        } else {
          // Dropped outside, clean up indicator
          if (dropIndicator.parentNode) dropIndicator.remove();
        }
      };

      handle.addEventListener('pointermove', onPointerMove);
      handle.addEventListener('pointerup', onPointerUp);
    });
  });
}


// --- HELPER TO STRIP DUPR RATING FOR PLAYERS ---
function getCleanPlayerName(name) {
  if (!name) return '';
  return String(name)
    .replace(/\s*\(\d+(?:\.\d+)?\)\s*$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatPlayerName(name) {
  if (!name) return '';
  const showDuprParam = new URLSearchParams(window.location.search).get('show_dupr') === 'true';
  if (!appState.isAdmin && !showDuprParam) {
    return getCleanPlayerName(name);
  }
  return String(name).replace(/\s+/g, ' ').trim();
}

// Helper to extract DUPR rating from player name
function getPlayerDupr(name) {
  if (!name) return 2.50;
  const match = String(name).match(/\((\d+(?:\.\d+)?)\)\s*$/);
  if (match && match[1]) {
    const val = parseFloat(match[1]);
    if (!isNaN(val)) return val;
  }
  return 2.50;
}

// Case-insensitive safe map key (guards Object.prototype & Firestore __reserved__ keys)
function normalizePlayerKey(name) {
  const clean = getCleanPlayerName(name).toLowerCase();
  if (!clean) return '';
  if (/^__.*__$/.test(clean) || clean === '__proto__' || clean === 'constructor' || clean === 'prototype' || clean === 'tostring' || clean === 'valueof') {
    return `p_${clean}`;
  }
  return clean;
}

function sanitizeAvatarUrl(url) {
  if (typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (/^https:\/\/[^\s"'<>]+$/i.test(trimmed)) {
    return trimmed;
  }
  return '';
}

function lookupPlayerMapEntry(mapObj, playerName) {
  if (!mapObj || typeof mapObj !== 'object' || !playerName) return null;
  const normKey = normalizePlayerKey(playerName);
  const clean = getCleanPlayerName(playerName);

  if (normKey && Object.hasOwn(mapObj, normKey)) {
    return mapObj[normKey];
  }
  if (clean && Object.hasOwn(mapObj, clean)) {
    return mapObj[clean];
  }
  if (normKey) {
    for (const key of Object.keys(mapObj)) {
      if (normalizePlayerKey(key) === normKey) {
        return mapObj[key];
      }
    }
  }
  return null;
}

function getPlayerAvatarUrl(playerName) {
  const raw = lookupPlayerMapEntry(appState.avatars, playerName);
  return sanitizeAvatarUrl(raw);
}

function getPlayerProfile(playerName) {
  return lookupPlayerMapEntry(appState.playerProfiles, playerName);
}

// Get initials (up to 2 characters)
function getPlayerInitials(name) {
  if (!name) return '';
  let clean = String(name).replace(/\+\s*\d+/g, '').replace(/\(.*\)/g, '').trim();
  const parts = clean.split(/\s+/).filter(p => p.length > 0);
  if (parts.length === 0) return '';
  if (parts.length === 1) {
    return parts[0][0].toUpperCase();
  }
  const firstLetter = parts[0][0];
  const lastLetter = parts[parts.length - 1][0];
  return (firstLetter + lastLetter).toUpperCase();
}

// Pick a beautiful color gradient based on player name hash (using CSS variables for dynamic themes)
function getAvatarGradient(name) {
  const colors = [
    'var(--avatar-grad-0)', // red/pink glass
    'var(--avatar-grad-1)', // orange/gold glass
    'var(--avatar-grad-2)', // blue glass
    'var(--avatar-grad-3)', // green glass
    'var(--avatar-grad-4)', // purple glass
    'var(--avatar-grad-5)', // cyan glass
  ];
  if (!name) return colors[0];
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  const index = Math.abs(hash) % colors.length;
  return colors[index];
}

// Safe global fallback when an avatar <img> fails to load
window.handleAvatarImgError = function(imgEl) {
  if (!imgEl || !imgEl.parentNode) return;
  const rawName = imgEl.getAttribute('data-player-name') || imgEl.getAttribute('alt') || '';
  const cleanName = getCleanPlayerName(rawName);
  const initials = getPlayerInitials(cleanName || '?') || '?';
  const gradient = getAvatarGradient(cleanName || 'player');
  const fallback = document.createElement('div');

  if (imgEl.classList.contains('entry-player-avatar')) {
    fallback.className = 'entry-player-avatar-initials';
    fallback.style.background = gradient;
  } else if (imgEl.classList.contains('reclub-player-avatar')) {
    fallback.className = 'reclub-player-avatar-fallback';
    fallback.style.background = gradient;
  } else {
    const size = parseInt(imgEl.style.width, 10) || 28;
    const isClickable = imgEl.classList.contains('clickable-avatar');
    fallback.className = isClickable ? 'player-avatar-initials clickable-avatar' : 'player-avatar-initials';
    fallback.style.width = `${size}px`;
    fallback.style.height = `${size}px`;
    fallback.style.fontSize = `${Math.round(size * 0.4)}px`;
    fallback.style.background = gradient;
    if (rawName) fallback.setAttribute('data-player-name', rawName);
    const rankStage = imgEl.getAttribute('data-rank-stage');
    if (rankStage) fallback.setAttribute('data-rank-stage', rankStage);
  }

  fallback.textContent = initials;
  imgEl.replaceWith(fallback);
};

// Consistent 24px circular avatar/initials for Player Entry & Reserves Bench alignment
function renderEntryPlayerAvatar(rawName) {
  const cleanName = getCleanPlayerName(rawName || '');
  const avatarUrl = cleanName ? getPlayerAvatarUrl(cleanName) : '';
  if (avatarUrl) {
    return `<img src="${escapeHtmlText(avatarUrl)}" class="entry-player-avatar" alt="${escapeHtmlText(cleanName)}" data-player-name="${escapeHtmlText(rawName || '')}" loading="lazy" onerror="window.handleAvatarImgError(this)">`;
  }
  const initials = getPlayerInitials(cleanName || '?') || '?';
  const gradient = getAvatarGradient(cleanName || 'player');
  return `<div class="entry-player-avatar-initials" style="background: ${gradient}">${escapeHtmlText(initials)}</div>`;
}

// Render dynamic avatar or fallback initials
function renderPlayerAvatar(player, size = 28, rankStage = null) {
  const rawName = (player && player.name) ? String(player.name) : '';
  const cleanName = getCleanPlayerName(rawName);
  const avatar = getPlayerAvatarUrl(rawName);
  const rankStageAttr = rankStage != null ? ` data-rank-stage="${escapeHtmlText(String(rankStage))}"` : '';
  if (avatar) {
    return `<img src="${escapeHtmlText(avatar)}" class="player-avatar-circle clickable-avatar" style="width: ${size}px; height: ${size}px;" alt="${escapeHtmlText(cleanName)}" data-player-name="${escapeHtmlText(rawName)}"${rankStageAttr} onerror="window.handleAvatarImgError(this)">`;
  }
  const initials = getPlayerInitials(cleanName);
  const gradient = getAvatarGradient(cleanName);
  return `
    <div class="player-avatar-initials clickable-avatar" style="width: ${size}px; height: ${size}px; font-size: ${size * 0.4}px; background: ${gradient}" data-player-name="${escapeHtmlText(rawName)}"${rankStageAttr}>
      ${escapeHtmlText(initials)}
    </div>
  `;
}

// Helper to compute overall ranks map (playerName -> rank)
// Players with 0 completed matches in targetCourts are omitted (no pre-game fake ranks).
function getGlobalRanksMap(targetCourts = null) {
  const ranksMap = new Map();
  const allPlayers = [];
  const seenNames = new Set();

  const resolvedCourts = targetCourts || (
    (appState.currentStage === 2 && appState.stage2ViewingQualifying)
      ? appState.stage1Courts
      : appState.courts
  );

  if (resolvedCourts && Array.isArray(resolvedCourts)) {
    resolvedCourts.forEach(court => {
      if (!court || !court.isActive || !Array.isArray(court.players)) return;

      const playedNames = new Set();
      if (Array.isArray(court.matches)) {
        court.matches.forEach(m => {
          if (!m || !m.isCompleted) return;
          [m.team1Player1, m.team1Player2, m.team2Player1, m.team2Player2].forEach(mp => {
            if (mp && mp.name) playedNames.add(mp.name);
          });
        });
      }

      court.players.forEach(p => {
        if (!p || !p.name) return;
        if (!playedNames.has(p.name)) return;
        if (!seenNames.has(p.name)) {
          seenNames.add(p.name);
          allPlayers.push({
            name: p.name,
            totalScore: p.totalScore || 0,
            pointsPlayed: p.pointsPlayed || 0,
            initialIndex: p.initialIndex ?? 0
          });
        }
      });
    });
  }

  allPlayers.sort(comparePlayersByStanding);

  allPlayers.forEach((p, index) => {
    ranksMap.set(p.name, index + 1);
  });

  return ranksMap;
}

// --- SCREEN 3: DASHBOARD RENDER ---
function renderDashboard(activeCourts) {
  // If no selected court, default to the first active court
  if (activeCourts.length > 0 && !activeCourts.some(c => c.courtNumber === appState.selectedCourtNumber)) {
    appState.selectedCourtNumber = activeCourts[0].courtNumber;
  }

  // Handle inline back button visibility on the dashboard (only visible for Admin)
  const inlineBackDashboard = document.getElementById('inline-back-dashboard');
  if (inlineBackDashboard) {
    inlineBackDashboard.style.display = appState.isAdmin ? 'flex' : 'none';
  }

  const court = activeCourts.find(c => c.courtNumber === appState.selectedCourtNumber) || activeCourts[0];
  const totalRounds = court ? court.matches.length : 0;

  const completedMatches = court && court.matches ? court.matches.filter(m => m.isCompleted).length : 0;
  const totalMatches = court && court.matches ? court.matches.length : 0;
  const progressTextEl = document.getElementById('dashboard-header-progress-text');
  if (progressTextEl) {
    progressTextEl.textContent = `${completedMatches} / ${totalMatches}`;
  }

  const TIER_NAMES = ["Gold Tier", "Silver Tier", "Bronze Tier", "Copper Tier", "Iron Tier", "Slate Tier"];

  // Update Stage 2 UI layout and text
  const stageBadge = document.getElementById('dashboard-stage-badge');
  const advanceCard = document.getElementById('dashboard-advance-card');
  const backLinkContainer = document.getElementById('stage2-back-link-container');
  const dashboardTitle = document.getElementById('dashboard-title');
  const leaderboardTitleText = document.getElementById('leaderboard-title-text');

  if (appState.currentStage === 2) {
    if (stageBadge) stageBadge.style.display = appState.stage2ViewingQualifying ? 'none' : 'block';

    // Check if there is an active court mismatch (seeding exceeded available courts)
    const activeStage1Courts = appState.stage1Courts ? appState.stage1Courts.filter(c => c.isActive) : [];
    const maxCourts = activeStage1Courts.length > 0 ? activeStage1Courts.length : 4;
    const currentActiveCourtsCount = appState.courts.filter(c => c.isActive).length;

    if (currentActiveCourtsCount > maxCourts && appState.isAdmin) {
      if (advanceCard) {
        advanceCard.style.display = 'flex';
        const advanceIcon = document.getElementById('dashboard-advance-icon');
        const advanceTitle = document.getElementById('dashboard-advance-title');
        const advanceDesc = document.getElementById('dashboard-advance-desc');
        const advanceBtnText = document.getElementById('btn-dashboard-advance-text');

        if (advanceIcon) advanceIcon.textContent = 'build';
        if (advanceTitle) advanceTitle.textContent = 'Seeding Mismatch Detected';
        if (advanceDesc) advanceDesc.textContent = `Round 2 is running on ${currentActiveCourtsCount} courts, but you set up only ${maxCourts} courts in Round 1. Click below to instantly re-seed into exactly ${maxCourts} tiers.`;
        if (advanceBtnText) advanceBtnText.textContent = 'Re-Seed Round 2';
      }
    } else {
      if (advanceCard) advanceCard.style.display = 'none';
    }

    if (backLinkContainer) backLinkContainer.style.display = 'flex';

    const toggleText = appState.stage2ViewingQualifying ? 'Back to Round 2 Standings' : 'View Round 1 Standings';
    const btnToggleText = document.getElementById('btn-toggle-stage-text');
    if (btnToggleText) btnToggleText.textContent = toggleText;

    if (dashboardTitle) {
      dashboardTitle.textContent = appState.stage2ViewingQualifying ? 'Round 1 Dashboard' : 'Round 2 Dashboard';
    }
    if (leaderboardTitleText) {
      leaderboardTitleText.textContent = appState.stage2ViewingQualifying ? 'Live Leaderboard (Round 1)' : 'Live Leaderboard (Round 2)';
    }
  } else {
    if (stageBadge) stageBadge.style.display = 'none';
    if (backLinkContainer) backLinkContainer.style.display = 'none';
    if (dashboardTitle) dashboardTitle.textContent = 'Round 1 Dashboard';
    if (leaderboardTitleText) leaderboardTitleText.textContent = 'Live Leaderboard (Round 1)';

    // Always show advancement options during Round 1 (Stage 1) for Admins
    if (appState.currentStage === 1 && appState.isAdmin) {
      if (advanceCard) {
        advanceCard.style.display = 'flex';
        const advanceIcon = document.getElementById('dashboard-advance-icon');
        const advanceTitle = document.getElementById('dashboard-advance-title');
        const advanceDesc = document.getElementById('dashboard-advance-desc');
        const advanceBtnText = document.getElementById('btn-dashboard-advance-text');

        if (checkStage1Completion()) {
          if (advanceIcon) advanceIcon.textContent = 'celebration';
          if (advanceTitle) advanceTitle.textContent = 'Round 1 Completed!';
          if (advanceDesc) advanceDesc.textContent = 'All qualifying matches across all courts have been completed. Seeding tiers are ready!';
          if (advanceBtnText) advanceBtnText.textContent = 'Advance to Round 2';
        } else {
          if (advanceIcon) advanceIcon.textContent = 'warning';
          if (advanceTitle) advanceTitle.textContent = 'Round 2 Transition';
          if (advanceDesc) advanceDesc.textContent = 'Round 1 matches are still in progress. You can manually force-advance to Round 2 based on current scores.';
          if (advanceBtnText) advanceBtnText.textContent = 'Force-Start Round 2';
        }
      }
    } else {
      if (advanceCard) advanceCard.style.display = 'none';
    }
  }

  // 1. Render Court Select Tabs
  const courtTabs = document.getElementById('dashboard-court-tabs');
  courtTabs.innerHTML = '';
  activeCourts.forEach(c => {
    const isSelected = c.courtNumber === appState.selectedCourtNumber;

    const completedCount = c.matches ? c.matches.filter(m => m.isCompleted).length : 0;
    const totalCount = c.matches ? c.matches.length : 0;
    const courtCompleted = totalCount > 0 && completedCount === totalCount;

    const tab = document.createElement('div');
    tab.className = `tab-chip ${isSelected ? 'active' : ''} ${courtCompleted ? 'completed' : ''}`;

    const courtDisplayName = c.courtName || `Court ${c.courtNumber}`;

    if (appState.currentStage === 2 && !appState.stage2ViewingQualifying) {
      const tierName = (TIER_NAMES[c.courtNumber - 1] || `Tier ${c.courtNumber}`).replace(/\s*tier/gi, '');
      
      let badgeHtml = '';
      if (courtCompleted) {
        badgeHtml = `<span class="material-symbols-outlined" style="font-size: 15px; font-weight: 800; color: var(--green);">check_circle</span>`;
      } else if (completedCount > 0) {
        badgeHtml = `<span class="tab-progress-badge" style="margin-left: 0; margin-top: 2px;">${completedCount}/${totalCount}</span>`;
      }

      tab.innerHTML = `
        <div style="display: flex; flex-direction: column; align-items: center; justify-content: center; line-height: 1.2; height: 100%;">
          <span style="display: inline-flex; align-items: center; gap: 6px; font-size: 14px; font-weight: 700;">
            ${badgeHtml}
            ${courtDisplayName}
          </span>
          <span style="font-size: 8px; font-weight: 800; opacity: 0.6; letter-spacing: 1px; text-transform: uppercase; margin-top: 1px;">${tierName}</span>
        </div>
      `;
    } else {
      if (courtCompleted) {
        tab.innerHTML = `<span class="material-symbols-outlined" style="font-size: 15px; font-weight: 800; color: var(--green); margin-right: 6px;">check_circle</span>${courtDisplayName}`;
      } else if (completedCount > 0) {
        tab.innerHTML = `${courtDisplayName}<span class="tab-progress-badge">${completedCount}/${totalCount}</span>`;
      } else {
        tab.textContent = courtDisplayName;
      }
    }

    tab.addEventListener('click', () => {
      appState.selectedCourtNumber = c.courtNumber;
      appState.viewingRound = c.activeRound;
      render();
    });
    courtTabs.appendChild(tab);
  });



  // 5. Render Leaderboard Items sorted descending
  const leaderboardContainer = document.getElementById('leaderboard-items-container');
  leaderboardContainer.innerHTML = '';

  const dashboardStage = (appState.currentStage === 2 && appState.stage2ViewingQualifying) ? 1 : appState.currentStage;
  const sortedPlayers = [...court.players].sort(comparePlayersByStanding);

  sortedPlayers.forEach((player, idx) => {
    const rank = idx + 1;
    const isFirst = rank === 1;

    const score = player.totalScore;
    const isPositive = score > 0;
    const isNegative = score < 0;

    let scoreClass = 'score-neutral';
    let prefix = '';
    if (isPositive) {
      scoreClass = 'score-positive';
      prefix = '+';
    } else if (isNegative) {
      scoreClass = 'score-negative';
    }

    const item = document.createElement('div');
    item.className = `leaderboard-item ${isFirst ? 'first-place' : ''}`;
    item.innerHTML = `
      <span class="leaderboard-rank">${rank}</span>
      <div style="display: flex; align-items: center; gap: 10px; flex-grow: 1; min-width: 0;">
        ${renderPlayerAvatar(player, 28, dashboardStage)}
        <span class="leaderboard-name" style="margin: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtmlText(formatPlayerName(player.name))}</span>
      </div>
      <span class="leaderboard-score-chip ${scoreClass}">${prefix}${score}</span>
    `;
    leaderboardContainer.appendChild(item);
  });

  // 6. Render Match Results Overview
  const overviewContainer = document.getElementById('match-results-overview-container');
  if (overviewContainer) {
    overviewContainer.innerHTML = '';
    
    if (court && court.matches && court.matches.length > 0) {
      court.matches.forEach((m, idx) => {
        const gameNum = idx + 1;
        const isActive = gameNum === court.activeRound;
        
        let statusHtml = '';
        let scoreHtml = '';
        
        if (m.isCompleted) {
          statusHtml = `<span class="overview-row-status-text completed">Completed</span>`;
          scoreHtml = `<span class="overview-row-score-badge">${m.team1Score} - ${m.team2Score}</span>`;
        } else if (isActive) {
          statusHtml = `<span class="overview-row-status-text in-progress"><span class="pulse-dot" style="width: 4px; height: 4px;"></span>In Progress</span>`;
          scoreHtml = `<span class="overview-row-vs-badge">VS</span>`;
        } else {
          statusHtml = `<span class="overview-row-status-text">Pending</span>`;
          scoreHtml = `<span class="overview-row-vs-badge">VS</span>`;
        }
        
        const showDuprParam = new URLSearchParams(window.location.search).get('show_dupr') === 'true';
        let team1AvgHtml = '';
        let team2AvgHtml = '';
        let diffHtml = '';
        
        if (showDuprParam) {
          const t1p1 = getPlayerDupr(m.team1Player1.name);
          const t1p2 = getPlayerDupr(m.team1Player2.name);
          const t2p1 = getPlayerDupr(m.team2Player1.name);
          const t2p2 = getPlayerDupr(m.team2Player2.name);
          
          const t1Avg = (t1p1 + t1p2) / 2;
          const t2Avg = (t2p1 + t2p2) / 2;
          const diff = Math.abs(t1Avg - t2Avg);
          
          team1AvgHtml = `<span style="font-size: 10px; color: var(--text-secondary); margin-top: 2px; font-weight: 500;">Avg: ${t1Avg.toFixed(2)}</span>`;
          team2AvgHtml = `<span style="font-size: 10px; color: var(--text-secondary); margin-top: 2px; font-weight: 500;">Avg: ${t2Avg.toFixed(2)}</span>`;
          diffHtml = `<span style="font-size: 10px; color: var(--text-secondary); font-weight: 500; margin-top: 4px;">&Delta; ${diff.toFixed(2)}</span>`;
        }

        const gameRow = document.createElement('div');
        gameRow.className = 'overview-row clickable';
        gameRow.addEventListener('click', (e) => {
          if (e.target.closest('.clickable-avatar')) return;

          appState.modal.open = true;
          appState.modal.courtNumber = court.courtNumber;
          appState.modal.matchIndex = idx;
          appState.modal.isStage1Archive = (appState.currentStage === 2 && appState.stage2ViewingQualifying);

          if (m.isCompleted) {
            appState.modal.score1 = m.team1Score;
            appState.modal.score2 = m.team2Score;
          } else {
            appState.modal.score1 = 0;
            appState.modal.score2 = 0;
          }

          render();
        });
        gameRow.innerHTML = `
          <div class="overview-row-header">
            <span class="overview-row-game-label">Game ${gameNum}</span>
            ${statusHtml}
          </div>
          <div class="overview-row-body">
            <div class="overview-row-team">
              <div style="display: flex; align-items: center; gap: 8px;">
                ${renderPlayerAvatar(m.team1Player1, 18, dashboardStage)}
                <span>${escapeHtmlText(formatPlayerName(m.team1Player1.name))}</span>
              </div>
              <div style="display: flex; align-items: center; gap: 8px;">
                ${renderPlayerAvatar(m.team1Player2, 18, dashboardStage)}
                <span>${escapeHtmlText(formatPlayerName(m.team1Player2.name))}</span>
              </div>
              ${team1AvgHtml}
            </div>
            <div class="overview-row-score-cell"${showDuprParam ? ' style="flex-direction: column;"' : ''}>
              ${scoreHtml}
              ${diffHtml}
            </div>
            <div class="overview-row-team team-2">
              <div style="display: flex; align-items: center; gap: 8px; justify-content: flex-end;">
                <span>${escapeHtmlText(formatPlayerName(m.team2Player1.name))}</span>
                ${renderPlayerAvatar(m.team2Player1, 18, dashboardStage)}
              </div>
              <div style="display: flex; align-items: center; gap: 8px; justify-content: flex-end;">
                <span>${escapeHtmlText(formatPlayerName(m.team2Player2.name))}</span>
                ${renderPlayerAvatar(m.team2Player2, 18, dashboardStage)}
              </div>
              ${team2AvgHtml}
            </div>
            <div class="overview-row-action">
              <span class="material-symbols-outlined" style="font-size: 18px;">${m.isCompleted ? 'edit_square' : 'add_circle'}</span>
            </div>
          </div>
        `;
        
        overviewContainer.appendChild(gameRow);
      });
    } else {
      overviewContainer.innerHTML = '<p style="color: var(--text-secondary); text-align: center; padding: 16px 0;">No matches generated for this court.</p>';
    }
  }

  // 7. Render Standings Grid
  const gridContainer = document.getElementById('standings-grid-container');
  if (gridContainer) {
    gridContainer.innerHTML = '';

    if (court && court.players && court.players.length > 0) {
      const sortedPlayers = [...court.players].sort(comparePlayersByStanding);

      const globalRanks = getGlobalRanksMap(activeCourts);
      let listHtml = '';

      sortedPlayers.forEach((player, idx) => {
        const globalRank = globalRanks.get(player.name) || '-';

        // Find matches player played on this court
        const playerMatches = (court.matches || []).filter(m =>
          m.team1Player1.name === player.name ||
          m.team1Player2.name === player.name ||
          m.team2Player1.name === player.name ||
          m.team2Player2.name === player.name
        );

        const diffs = [];
        const maxGames = playerMatches.length > 0 ? playerMatches.length : 4;
        for (let i = 0; i < maxGames; i++) {
          if (i < playerMatches.length) {
            const match = playerMatches[i];
            if (match.isCompleted) {
              const isTeam1 = (match.team1Player1.name === player.name || match.team1Player2.name === player.name);
              const diff = isTeam1 ? (match.team1Score - match.team2Score) : (match.team2Score - match.team1Score);
              diffs.push(diff);
            } else {
              diffs.push('-');
            }
          } else {
            diffs.push('-');
          }
        }

        const hasPlayedAny = playerMatches.some(m => m.isCompleted);
        const groupRank = hasPlayedAny ? (idx + 1) : '-';

        // Format game pills HTML
        let pillsHtml = '';
        diffs.forEach(diff => {
          if (diff === '-') {
            pillsHtml += `<div class="game-pill neutral">-</div>`;
          } else if (diff > 0) {
            pillsHtml += `<div class="game-pill positive">+${diff}</div>`;
          } else if (diff < 0) {
            pillsHtml += `<div class="game-pill negative">${diff}</div>`;
          } else {
            pillsHtml += `<div class="game-pill neutral">0</div>`;
          }
        });

        // Format total score badge
        let totalClass = 'neutral';
        let totalVal = '0';
        if (player.totalScore > 0) {
          totalClass = 'positive';
          totalVal = `+${player.totalScore}`;
        } else if (player.totalScore < 0) {
          totalClass = 'negative';
          totalVal = `${player.totalScore}`;
        }

        const groupRankBadgeHtml = hasPlayedAny
          ? `<div class="grid-group-rank-badge">#${groupRank}</div>`
          : '';
        const overallRankHtml = globalRank !== '-'
          ? `<span class="grid-player-tot-rank">Overall #${globalRank}</span>`
          : '';

        listHtml += `
          <div class="grid-player-row">
            <div class="grid-player-main">
              <div class="grid-player-left">
                ${groupRankBadgeHtml}
                ${renderPlayerAvatar(player, 32, dashboardStage)}
                <div class="grid-player-details">
                  <span class="grid-player-name">${escapeHtmlText(formatPlayerName(player.name).toUpperCase())}</span>
                  ${overallRankHtml}
                </div>
              </div>
              <div class="grid-player-right">
                <div class="grid-player-total-badge ${totalClass}">${totalVal} pts</div>
              </div>
            </div>
            <div class="grid-player-games">
              <span class="grid-games-label">GAMES:</span>
              <div class="grid-games-pills">
                ${pillsHtml}
              </div>
            </div>
          </div>
        `;
      });

      gridContainer.innerHTML = listHtml;
    } else {
      gridContainer.innerHTML = '<p style="color: var(--text-secondary); text-align: center; padding: 16px 0;">No players found on this court.</p>';
    }
  }
}

// --- DIALOG MODAL SCORE STEPPER RENDER ---
function renderScoreModal() {
  const modal = document.getElementById('score-modal');
  if (!modal) return;

  const removeModalOpenIfNoOtherModal = () => {
    const otherOpenModal = Array.from(document.querySelectorAll('.modal-overlay:not(.view-hidden)'))
      .some(el => el !== modal);
    if (!otherOpenModal) {
      document.body.classList.remove('modal-open');
    }
  };

  if (!appState.modal.open) {
    modal.classList.add('view-hidden');
    removeModalOpenIfNoOtherModal();
    return;
  }

  const sourceCourts = (appState.modal && appState.modal.isStage1Archive)
    ? appState.stage1Courts
    : appState.courts;
  const court = Array.isArray(sourceCourts)
    ? sourceCourts.find(c => c && c.courtNumber === appState.modal.courtNumber)
    : null;
  const match = court && Array.isArray(court.matches) ? court.matches[appState.modal.matchIndex] : null;

  if (!court || !match || !match.team1Player1 || !match.team1Player2 || !match.team2Player1 || !match.team2Player2) {
    appState.modal.open = false;
    modal.classList.add('view-hidden');
    removeModalOpenIfNoOtherModal();
    return;
  }

  modal.classList.remove('view-hidden');
  // Delayed class append to trigger smooth CSS transition slide-up
  setTimeout(() => {
    document.body.classList.add('modal-open');
  }, 10);

  // Resolve custom court/tier label
  let courtLabel = court.courtName || `Court ${court.courtNumber}`;
  if (appState.currentStage === 2 && !appState.modal.isStage1Archive) {
    const TIER_NAMES = ["Gold Tier", "Silver Tier", "Bronze Tier", "Copper Tier", "Iron Tier", "Slate Tier"];
    const tierName = (TIER_NAMES[court.courtNumber - 1] || `Tier ${court.courtNumber}`).replace(/\s*tier/gi, '');
    const courtDisplayName = court.courtName || `Court ${court.courtNumber}`;
    courtLabel = `${courtDisplayName} (${tierName})`;
  }

  // Set players avatars + names in modal (two stacked lines per team)
  const modalStage = appState.modal.isStage1Archive ? 1 : appState.currentStage;
  document.getElementById('modal-court-round-badge').textContent = `${courtLabel} • Game ${appState.modal.matchIndex + 1}`;
  const renderModalTeamStack = (p1, p2) => `
    <div class="modal-team-player-line">
      ${renderPlayerAvatar(p1, 26, modalStage)}
      <span class="modal-team-player-name">${escapeHtmlText(formatPlayerName(p1.name))}</span>
    </div>
    <div class="modal-team-player-line">
      ${renderPlayerAvatar(p2, 26, modalStage)}
      <span class="modal-team-player-name">${escapeHtmlText(formatPlayerName(p2.name))}</span>
    </div>
  `;
  const team1El = document.getElementById('modal-team1-names');
  const team2El = document.getElementById('modal-team2-names');
  if (team1El) team1El.innerHTML = renderModalTeamStack(match.team1Player1, match.team1Player2);
  if (team2El) team2El.innerHTML = renderModalTeamStack(match.team2Player1, match.team2Player2);

  // Show Clear Score button only when editing a completed match
  const clearScoreBtn = document.getElementById('modal-clear-score-btn');
  if (clearScoreBtn) {
    clearScoreBtn.classList.toggle('view-hidden', !match.isCompleted);
  }

  // Steppers Score Badges
  const val1 = document.getElementById('stepper-val-1');
  const val2 = document.getElementById('stepper-val-2');
  if (val1) val1.textContent = appState.modal.score1;
  if (val2) val2.textContent = appState.modal.score2;

  // Color highlights on winning stepper badge
  if (val1) {
    val1.className = appState.modal.score1 > appState.modal.score2 ? 'stepper-value-badge winning' : 'stepper-value-badge';
  }
  if (val2) {
    val2.className = appState.modal.score2 > appState.modal.score1 ? 'stepper-value-badge winning' : 'stepper-value-badge';
  }

  // Update active state on 0-15 score grid pills
  document.querySelectorAll('#score-grid-team1 .score-pill').forEach(pill => {
    const val = parseInt(pill.dataset.val, 10);
    pill.classList.toggle('active', val === appState.modal.score1);
  });
  document.querySelectorAll('#score-grid-team2 .score-pill').forEach(pill => {
    const val = parseInt(pill.dataset.val, 10);
    pill.classList.toggle('active', val === appState.modal.score2);
  });


}

// ----------------------------------------------------
// SCORE SUBMISSION ENGINE
// ----------------------------------------------------

function submitScore(courtNumber, matchIndex, score1, score2) {
  const sourceCourts = (appState.modal && appState.modal.isStage1Archive)
    ? appState.stage1Courts
    : appState.courts;
  if (!sourceCourts) return;
  const court = sourceCourts.find(c => c.courtNumber === courtNumber);
  if (!court || !court.matches) return;
  const match = court.matches[matchIndex];
  if (!match) return;

  // Set new score details and recalculate court totals cleanly (prevents aliased double-counting)
  match.team1Score = score1;
  match.team2Score = score2;
  match.isCompleted = true;

  recalculateScoresForCourt(court);

  // If the score was input on the court's current active round, auto advance the active round if appropriate
  if (matchIndex + 1 === court.activeRound && court.activeRound < court.matches.length) {
    court.activeRound++;
    appState.viewingRound = court.activeRound;
  }
}

function clearMatchScore(courtNumber, matchIndex) {
  const sourceCourts = (appState.modal && appState.modal.isStage1Archive)
    ? appState.stage1Courts
    : appState.courts;
  if (!sourceCourts) return;
  const court = sourceCourts.find(c => c.courtNumber === courtNumber);
  if (!court || !court.matches) return;
  const match = court.matches[matchIndex];
  if (!match) return;

  match.team1Score = null;
  match.team2Score = null;
  match.isCompleted = false;

  recalculateScoresForCourt(court);

  const firstIncompleteIdx = court.matches.findIndex(m => !m.isCompleted);
  if (firstIncompleteIdx !== -1) {
    court.activeRound = firstIncompleteIdx + 1;
    if (appState.selectedCourtNumber === court.courtNumber) {
      appState.viewingRound = court.activeRound;
    }
  }
}

// ----------------------------------------------------
// EVENT HANDLERS REGISTRATION
// ----------------------------------------------------

function setupEventListeners() {
  // Theme Toggle Button Handler
  const themeToggle = document.getElementById('theme-toggle');
  const themeIcon = document.getElementById('theme-icon');
  if (themeToggle && themeIcon) {
    // Check saved preference
    const savedTheme = localStorage.getItem('theme') || 'light';
    if (savedTheme === 'light') {
      document.documentElement.setAttribute('data-theme', 'light');
      themeIcon.textContent = 'dark_mode';
    } else {
      document.documentElement.removeAttribute('data-theme');
      themeIcon.textContent = 'light_mode';
    }

    themeToggle.addEventListener('click', () => {
      const isLight = document.documentElement.getAttribute('data-theme') === 'light';
      if (isLight) {
        document.documentElement.removeAttribute('data-theme');
        localStorage.setItem('theme', 'dark');
        themeIcon.textContent = 'light_mode';
      } else {
        document.documentElement.setAttribute('data-theme', 'light');
        localStorage.setItem('theme', 'light');
        themeIcon.textContent = 'dark_mode';
      }
    });
  }

  // AppBar Back Button Handler (Hidden by CSS, kept for safety)
  const backBtn = document.getElementById('app-back-btn');
  if (backBtn) {
    backBtn.addEventListener('click', () => {
      if (!appState.isAdmin) return; // User mode has no back button navigation
      if (appState.currentView === 'player-entry') {
        navigateTo('court-setup');
      } else if (appState.currentView === 'dashboard') {
        navigateTo('court-setup');
      }
    });
  }

  // Inline Back Buttons
  const inlineBackEntry = document.getElementById('inline-back-entry');
  if (inlineBackEntry) {
    inlineBackEntry.addEventListener('click', () => {
      if (!appState.isAdmin) return;
      navigateTo('court-setup');
    });
  }

  const inlineBackStage2 = document.getElementById('inline-back-stage2');
  if (inlineBackStage2) {
    inlineBackStage2.addEventListener('click', () => {
      if (!appState.isAdmin) return;
      navigateTo('dashboard');
    });
  }

  const inlineBackDashboard = document.getElementById('inline-back-dashboard');
  if (inlineBackDashboard) {
    inlineBackDashboard.addEventListener('click', () => {
      if (!appState.isAdmin) return;
      showCustomConfirm(
        "Go back to Player Entry?",
        "Returning to Player Entry lets you edit player names or inspect rosters. Scores stay intact unless you regenerate pairings.",
        "settings",
        () => {
          navigateTo('player-entry');
        }
      );
    });
  }

  // Screen 1 Setup: Next button click
  const setupNextBtn = document.getElementById('setup-next-btn');
  if (setupNextBtn) {
    setupNextBtn.addEventListener('click', () => {
      navigateTo('player-entry');
    });
  }

  // Screen 2 Entry: Generate Pairings button click
  const entryGenerateBtn = document.getElementById('entry-generate-btn');
  if (entryGenerateBtn) {
    entryGenerateBtn.addEventListener('click', () => {
      const runFreshTournamentGeneration = () => {
        const activeCourts = appState.courts.filter(c => c.isActive);
        if (activeCourts.length === 0) return;

        // Always start a clean Round 1 tournament when generating pairings from Player Entry
        resetToFreshStage1State();

        // Clear inactive courts so stale matches/players never linger
        appState.courts.forEach(c => {
          if (!c.isActive) {
            c.players = [];
            c.matches = [];
            c.activeRound = 1;
          }
        });

        // Commit Names & Run Matchmaking Engine for all active courts
        activeCourts.forEach(court => {
          const entry = appState.entryState[court.courtNumber];
          court.players = entry.names
            .filter(n => n && n.trim() !== '')
            .map((n, idx) => new Player(n.trim(), idx));

          generatePairingsForCourt(court);
        });

        // Default viewing select states for Dashboard
        appState.selectedCourtNumber = activeCourts[0].courtNumber;
        appState.viewingRound = activeCourts[0].activeRound;

        navigateTo('admin-success');
        saveStateToCloud(); // Save automatically to Firestore
      };

      if (appState.currentStage === 2 || hasCompletedMatchesInTournament()) {
        showCustomConfirm(
          "Start Fresh Round 1?",
          "Generating new pairings will start a fresh Round 1 tournament and clear all previous Round 1 and Round 2 scores. Continue?",
          "warning",
          runFreshTournamentGeneration
        );
      } else {
        runFreshTournamentGeneration();
      }
    });
  }

  // Modal Stepper Controllers
  const stepperPlus1 = document.getElementById('stepper-plus-1');
  if (stepperPlus1) {
    stepperPlus1.addEventListener('click', () => {
      if (appState.modal.score1 < 21) {
        appState.modal.score1++;
        render();
      }
    });
  }

  const stepperMinus1 = document.getElementById('stepper-minus-1');
  if (stepperMinus1) {
    stepperMinus1.addEventListener('click', () => {
      if (appState.modal.score1 > 0) {
        appState.modal.score1--;
        render();
      }
    });
  }

  const stepperPlus2 = document.getElementById('stepper-plus-2');
  if (stepperPlus2) {
    stepperPlus2.addEventListener('click', () => {
      if (appState.modal.score2 < 21) {
        appState.modal.score2++;
        render();
      }
    });
  }

  const stepperMinus2 = document.getElementById('stepper-minus-2');
  if (stepperMinus2) {
    stepperMinus2.addEventListener('click', () => {
      if (appState.modal.score2 > 0) {
        appState.modal.score2--;
        render();
      }
    });
  }

  // Score Grid Pill Listeners (0-15 selection)
  document.querySelectorAll('.score-pill').forEach(pill => {
    pill.addEventListener('click', () => {
      const team = parseInt(pill.dataset.team, 10);
      const val = parseInt(pill.dataset.val, 10);
      if (team === 1) {
        appState.modal.score1 = val;
      } else if (team === 2) {
        appState.modal.score2 = val;
      }
      render();
    });
  });

  // Modal Actions
  const scoreModalEl = document.getElementById('score-modal');
  if (scoreModalEl) {
    scoreModalEl.addEventListener('click', (e) => {
      if (e.target === scoreModalEl) {
        appState.modal.open = false;
        render();
      }
    });
  }

  const modalCloseBtn = document.getElementById('modal-close-btn');
  if (modalCloseBtn) {
    modalCloseBtn.addEventListener('click', () => {
      appState.modal.open = false;
      render();
    });
  }

  const modalClearScoreBtn = document.getElementById('modal-clear-score-btn');
  if (modalClearScoreBtn) {
    modalClearScoreBtn.addEventListener('click', () => {
      const courtNum = appState.modal.courtNumber;
      const matchIdx = appState.modal.matchIndex;
      showCustomConfirm(
        "Clear Match Score?",
        `Reset Game ${matchIdx + 1} back to unplayed? Standings will recalculate immediately.`,
        "restart_alt",
        () => {
          clearMatchScore(courtNum, matchIdx);
          appState.modal.open = false;
          render();
          saveStateToCloud();
          showPremiumToast(`Cleared score for Game ${matchIdx + 1}.`);
        }
      );
    });
  }

  const modalConfirmBtn = document.getElementById('modal-confirm-btn');
  if (modalConfirmBtn) {
    modalConfirmBtn.addEventListener('click', () => {
      const executeScoreSubmit = () => {
        submitScore(
          appState.modal.courtNumber,
          appState.modal.matchIndex,
          appState.modal.score1,
          appState.modal.score2
        );
        appState.modal.open = false;

        // Auto-advancement hook during Group Stage (Stage 1) for both Admins and Players
        if (appState.currentStage === 1 && checkStage1Completion()) {
          launchFinalStageAutomatically();
          saveStateToCloud(); // Save auto-advancement to Cloud!
          if (appState.isAdmin) {
            navigateTo('admin-success');
          } else {
            navigateTo('dashboard');
          }
        } else {
          render();
          saveStateToCloud(); // Save automatically to Firestore
        }
      };

      if (appState.modal.score1 === 0 && appState.modal.score2 === 0) {
        showCustomConfirm(
          "Submit 0 - 0 Score?",
          "Both teams are set to 0. Are you sure you want to record a 0 - 0 score?",
          "warning",
          executeScoreSubmit
        );
        return;
      }

      if (appState.modal.score1 === appState.modal.score2) {
        showCustomConfirm(
          "Submit Tied Score?",
          `Both teams are tied at ${appState.modal.score1} - ${appState.modal.score2}. Record this tied score anyway?`,
          "warning",
          executeScoreSubmit
        );
        return;
      }

      executeScoreSubmit();
    });
  }

  // Cloud Saving Actions
  const cloudSaveBtn = document.getElementById('btn-cloud-save');
  if (cloudSaveBtn) {
    cloudSaveBtn.addEventListener('click', () => {
      saveStateToCloud();
    });
  }

  const resetMixerBtn = document.getElementById('btn-reset-mixer');
  if (resetMixerBtn) {
    resetMixerBtn.addEventListener('click', () => {
      showCustomConfirm(
        "DANGER ZONE",
        "Are you absolutely sure you want to reset the mixer? This will permanently delete all current scores, pairings, and cloud data for this tournament.",
        "delete_forever",
        () => {
          resetMixer();
        }
      );
    });
  }

  const redirectToPlayerDashboard = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete('admin');
    url.hash = ''; // Clear any hash
    if (url.pathname.endsWith('admin.html')) {
      url.pathname = url.pathname.replace('admin.html', 'index.html');
    }
    window.open(url.toString(), '_blank');
  };

  const resumeDashboardBtn = document.getElementById('btn-resume-dashboard');
  if (resumeDashboardBtn) {
    resumeDashboardBtn.addEventListener('click', () => {
      navigateTo('admin-success');
    });
  }

  // Seeding Logic Selection Bindings
  const btnSeedingScore = document.getElementById('btn-seeding-score');
  const btnSeedingRank = document.getElementById('btn-seeding-rank');
  if (btnSeedingScore) {
    btnSeedingScore.addEventListener('click', () => {
      appState.seedingLogic = 'score-based';
      saveStateToCloud();
      render();
    });
  }
  if (btnSeedingRank) {
    btnSeedingRank.addEventListener('click', () => {
      appState.seedingLogic = 'rank-based';
      saveStateToCloud();
      render();
    });
  }

  // Stage 2 Navigation & Promotion Bindings
  const dashboardAdvanceBtn = document.getElementById('btn-dashboard-advance');
  if (dashboardAdvanceBtn) {
    dashboardAdvanceBtn.addEventListener('click', () => {
      if (appState.currentStage === 2) {
        if (confirm("Are you sure you want to re-seed Round 2? This will overwrite current Round 2 matches and scores, but your Round 1 scores are 100% safe.")) {
          launchFinalStageAutomatically();
          render();
          saveStateToCloud(); // Save to cloud!
        }
        return;
      }

      const hasCompleted = checkStage1Completion();
      const msg = hasCompleted
        ? "All Round 1 matches are completed! Do you want to automatically launch Round 2?"
        : "Round 1 matches are not all completed. Do you want to force-launch Round 2 based on current scores?";
      if (confirm(msg)) {
        launchFinalStageAutomatically();
        saveStateToCloud(); // Save to cloud!
        navigateTo('admin-success');
      }
    });
  }

  const confirmStage2Btn = document.getElementById('btn-confirm-stage2');
  if (confirmStage2Btn) {
    confirmStage2Btn.addEventListener('click', () => {
      confirmStage2();
    });
  }

  const toggleStageViewBtn = document.getElementById('btn-toggle-stage-view');
  if (toggleStageViewBtn) {
    toggleStageViewBtn.addEventListener('click', () => {
      appState.stage2ViewingQualifying = !appState.stage2ViewingQualifying;

      // Switch active court selections to match viewing stage
      const sourceCourts = appState.stage2ViewingQualifying ? appState.stage1Courts : appState.courts;
      const activeCourts = Array.isArray(sourceCourts) ? sourceCourts.filter(c => c && c.isActive) : [];
      if (activeCourts.length > 0) {
        appState.selectedCourtNumber = activeCourts[0].courtNumber;
        appState.viewingRound = activeCourts[0].activeRound;
      }
      render();
    });
  }

  const successViewLiveBtn = document.getElementById('btn-success-view-live');
  if (successViewLiveBtn) {
    successViewLiveBtn.addEventListener('click', () => {
      redirectToPlayerDashboard();
    });
  }

  const successToSetupBtn = document.getElementById('btn-success-to-setup');
  if (successToSetupBtn) {
    successToSetupBtn.addEventListener('click', () => {
      navigateTo('court-setup');
    });
  }

  const successSaveHistoryBtn = document.getElementById('btn-success-save-history');
  if (successSaveHistoryBtn) {
    successSaveHistoryBtn.addEventListener('click', () => {
      showSaveGameModal(successSaveHistoryBtn);
    });
  }

  const setupSaveHistoryBtn = document.getElementById('btn-setup-save-history');
  if (setupSaveHistoryBtn) {
    setupSaveHistoryBtn.addEventListener('click', () => {
      showSaveGameModal(setupSaveHistoryBtn);
    });
  }

  const successViewHistoryBtn = document.getElementById('btn-success-view-history');
  if (successViewHistoryBtn) {
    successViewHistoryBtn.addEventListener('click', () => {
      window.open('/history', '_blank');
    });
  }

  const successResetBtn = document.getElementById('btn-success-reset');
  if (successResetBtn) {
    successResetBtn.addEventListener('click', () => {
      showCustomConfirm(
        "RESET TOURNAMENT",
        "Are you sure you want to reset the entire tournament? This will clear all players, matches, and scores across all courts locally and in the Cloud.",
        "delete_forever",
        () => {
          resetMixer();
        }
      );
    });
  }

  // Premium Bottom Navigation items click events
  const navRound1 = document.getElementById('nav-round1');
  if (navRound1) {
    navRound1.addEventListener('click', () => {
      if (appState.currentStage === 1) {
        if (appState.currentView === 'dashboard') {
          // Already in Group Stage dashboard
          return;
        }
        navigateTo('dashboard');
        return;
      }

      if (!appState.stage2ViewingQualifying) {
        appState.stage2ViewingQualifying = true;

        // Switch active court selections to match Stage 1 courts
        const activeCourts = appState.stage1Courts ? appState.stage1Courts.filter(c => c.isActive) : [];
        if (activeCourts.length > 0) {
          appState.selectedCourtNumber = activeCourts[0].courtNumber;
          appState.viewingRound = activeCourts[0].activeRound;
        }
      }
      navigateTo('dashboard');
    });
  }

  const navRound2 = document.getElementById('nav-round2');
  if (navRound2) {
    navRound2.addEventListener('click', () => {
      if (appState.currentStage === 1) {
        const hasCompleted = checkStage1Completion();
        if (hasCompleted) {
          // Fail-safe: if all Round 1 matches are completed, clicking the tab auto-launches Round 2!
          launchFinalStageAutomatically();
          saveStateToCloud(); // Save to cloud!
          if (appState.isAdmin) {
            navigateTo('admin-success');
          } else {
            navigateTo('dashboard');
          }
          return;
        }

        if (appState.isAdmin) {
          const msg = "Round 1 matches are not all completed. Do you want to force-launch Round 2 based on current scores?";
          if (confirm(msg)) {
            launchFinalStageAutomatically();
            saveStateToCloud(); // Save to cloud!
            navigateTo('admin-success');
          }
        } else {
          showPremiumToast("Round 2 will begin automatically once all Round 1 matches are completed!");
        }
        return;
      }

      if (appState.stage2ViewingQualifying) {
        appState.stage2ViewingQualifying = false;

        // Switch active court selections to match Stage 2 courts
        const activeCourts = appState.courts ? appState.courts.filter(c => c.isActive) : [];
        if (activeCourts.length > 0) {
          appState.selectedCourtNumber = activeCourts[0].courtNumber;
          appState.viewingRound = activeCourts[0].activeRound;
        }
      }
      navigateTo('dashboard');
    });
  }

  const navLeaderboard = document.getElementById('nav-leaderboard');
  if (navLeaderboard) {
    navLeaderboard.addEventListener('click', () => {
      navigateTo('global-leaderboard');
    });
  }

  const navOverview = document.getElementById('nav-overview');
  if (navOverview) {
    navOverview.addEventListener('click', () => {
      navigateTo('overview');
    });
  }

  const navSetup = document.getElementById('nav-setup');
  if (navSetup) {
    navSetup.addEventListener('click', () => {
      if (appState.isAdmin) {
        showCustomConfirm(
          "Go to Setup?",
          "Are you sure you want to go back to the setup page? You will leave the active dashboard.",
          "settings",
          () => {
            navigateTo('court-setup');
          }
        );
      }
    });
  }

  // Setup Confirm Modal Handlers
  const confirmModalEl = document.getElementById('confirm-modal');
  const confirmModalCancel = document.getElementById('confirm-modal-cancel');
  const confirmModalOk = document.getElementById('confirm-modal-ok');

  if (confirmModalEl) {
    confirmModalEl.addEventListener('click', (e) => {
      if (e.target === confirmModalEl) {
        confirmCallback = null;
        hideCustomConfirm();
      }
    });
  }

  if (confirmModalCancel) {
    confirmModalCancel.addEventListener('click', () => {
      confirmCallback = null;
      hideCustomConfirm();
    });
  }

  if (confirmModalOk) {
    confirmModalOk.addEventListener('click', () => {
      const cb = confirmCallback;
      confirmCallback = null;
      hideCustomConfirm();
      if (cb) {
        cb();
      }
    });
  }

  // Court Name Modal Handlers
  const courtNameModal = document.getElementById('court-name-modal');
  const courtNameModalCancel = document.getElementById('court-name-modal-cancel');
  const courtNameModalSave = document.getElementById('court-name-modal-save');
  const courtNameModalInput = document.getElementById('court-name-modal-input');

  if (courtNameModalCancel) {
    courtNameModalCancel.addEventListener('click', hideCourtNameModal);
  }

  if (courtNameModalSave) {
    courtNameModalSave.addEventListener('click', saveCourtNameFromModal);
  }

  if (courtNameModalInput) {
    courtNameModalInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        saveCourtNameFromModal();
      } else if (e.key === 'Escape') {
        hideCourtNameModal();
      }
    });
  }

  if (courtNameModal) {
    courtNameModal.addEventListener('click', (e) => {
      if (e.target === courtNameModal) {
        hideCourtNameModal();
      }
    });
  }

  // How It Works / Player Help Modal Logic
  const helpModal = document.getElementById('help-modal');
  const btnPlayerHelp = document.getElementById('btn-player-help');
  const btnStandbyHelp = document.getElementById('btn-standby-help');
  const helpCloseBtn = document.getElementById('help-modal-close-btn');
  const helpConfirmBtn = document.getElementById('help-modal-confirm-btn');

  const showHelpModal = () => {
    if (helpModal) {
      helpModal.classList.remove('view-hidden');
      document.body.classList.add('modal-open');
    }
  };

  const hideHelpModal = () => {
    if (helpModal) {
      helpModal.classList.add('view-hidden');
      document.body.classList.remove('modal-open');
    }
  };

  if (btnPlayerHelp) btnPlayerHelp.addEventListener('click', showHelpModal);
  if (btnStandbyHelp) btnStandbyHelp.addEventListener('click', showHelpModal);
  if (helpCloseBtn) helpCloseBtn.addEventListener('click', hideHelpModal);
  if (helpConfirmBtn) helpConfirmBtn.addEventListener('click', hideHelpModal);

  // Also close help modal if overlay is clicked
  if (helpModal) {
    helpModal.addEventListener('click', (e) => {
      if (e.target === helpModal) {
        hideHelpModal();
      }
    });
  }

  // Set up AI magic auto fill
  setupMagicAutoFill();

  // --- PROFILE PICTURE VIEWER MODAL LOGIC ---
  const profilePictureModal = document.getElementById('profile-picture-modal');
  const profilePictureModalClose = document.getElementById('profile-picture-modal-close');
  
  const hideProfilePictureModal = () => {
    if (!profilePictureModal) return;
    const otherOpenModal = Array.from(document.querySelectorAll('.modal-overlay:not(.view-hidden)'))
      .some(el => el !== profilePictureModal);
    if (otherOpenModal) {
      profilePictureModal.classList.add('view-hidden');
    } else {
      document.body.classList.remove('modal-open');
      setTimeout(() => {
        profilePictureModal.classList.add('view-hidden');
      }, 350);
    }
  };

  if (profilePictureModalClose) {
    profilePictureModalClose.addEventListener('click', hideProfilePictureModal);
  }

  if (profilePictureModal) {
    profilePictureModal.addEventListener('click', (e) => {
      if (e.target === profilePictureModal) {
        hideProfilePictureModal();
      }
    });
  }

  // Handle Escape key to close the topmost open modal
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (profilePictureModal && !profilePictureModal.classList.contains('view-hidden')) {
      hideProfilePictureModal();
      return;
    }
    const confirmModal = document.getElementById('confirm-modal');
    if (confirmModal && !confirmModal.classList.contains('view-hidden')) {
      confirmCallback = null;
      hideCustomConfirm();
      return;
    }
    if (appState.modal && appState.modal.open) {
      appState.modal.open = false;
      render();
      return;
    }
    const aiUploadModal = document.getElementById('ai-upload-modal');
    if (aiUploadModal && !aiUploadModal.classList.contains('view-hidden')) {
      const aiCloseBtn = document.getElementById('ai-modal-close-btn');
      if (aiCloseBtn) aiCloseBtn.click();
      return;
    }
    if (helpModal && !helpModal.classList.contains('view-hidden')) {
      hideHelpModal();
    }
  });

  // Event delegation to catch clicks on any player avatar
  document.body.addEventListener('click', (e) => {
    const avatarEl = e.target.closest('.clickable-avatar');
    if (!avatarEl) return;

    const playerName = avatarEl.getAttribute('data-player-name');
    if (!playerName) return;

    const rankStageAttr = avatarEl.getAttribute('data-rank-stage');
    const avatarContainer = document.getElementById('profile-picture-modal-avatar-container');
    const nameEl = document.getElementById('profile-picture-modal-name');
    const rankEl = document.getElementById('profile-picture-modal-rank');

    if (avatarContainer) {
      avatarContainer.innerHTML = renderPlayerAvatar({ name: playerName }, 160);
      
      // Remove clickable behavior from the modal preview copy
      const previewAvatar = avatarContainer.querySelector('.clickable-avatar');
      if (previewAvatar) {
        previewAvatar.classList.remove('clickable-avatar');
        previewAvatar.style.cursor = 'default';
        previewAvatar.style.transform = 'none';
        previewAvatar.style.boxShadow = 'none';
      }

      // Customize preview copy styling for high resolution presentation
      const previewImg = avatarContainer.querySelector('img');
      if (previewImg) {
        previewImg.style.width = '160px';
        previewImg.style.height = '160px';
        previewImg.style.border = '3px solid var(--neon)';
        previewImg.style.boxShadow = '0 8px 24px var(--neon-glow)';
      } else {
        const previewDiv = avatarContainer.querySelector('div');
        if (previewDiv) {
          previewDiv.style.width = '160px';
          previewDiv.style.height = '160px';
          previewDiv.style.fontSize = '64px';
          previewDiv.style.border = '3px solid var(--border-gloss)';
          previewDiv.style.boxShadow = '0 8px 24px rgba(0,0,0,0.2)';
        }
      }
    }

    if (nameEl) {
      nameEl.textContent = formatPlayerName(playerName);
    }

    const usernameEl = document.getElementById('profile-picture-modal-username');
    if (usernameEl) {
      const prof = getPlayerProfile(playerName);
      if (prof && prof.reclubUsername) {
        usernameEl.textContent = `@${prof.reclubUsername}`;
        usernameEl.classList.remove('view-hidden');
      } else {
        usernameEl.textContent = '';
        usernameEl.classList.add('view-hidden');
      }
    }

    if (rankEl) {
      let targetCourtsForRank;
      if (rankStageAttr === '1' && appState.currentStage === 2) {
        targetCourtsForRank = appState.stage1Courts;
      } else if (rankStageAttr === '2') {
        targetCourtsForRank = appState.courts;
      } else if (appState.currentView === 'overview') {
        targetCourtsForRank = (appState.overviewViewStage === 1 && appState.currentStage === 2)
          ? appState.stage1Courts
          : appState.courts;
      } else if (appState.currentView === 'global-leaderboard') {
        targetCourtsForRank = (appState.currentStage === 2 && appState.leaderboardViewMode === 'stage1')
          ? appState.stage1Courts
          : appState.courts;
      } else {
        targetCourtsForRank = (appState.currentStage === 2 && appState.stage2ViewingQualifying)
          ? appState.stage1Courts
          : appState.courts;
      }

      const globalRanks = getGlobalRanksMap(targetCourtsForRank);
      const rank = globalRanks.get(playerName);
      rankEl.textContent = rank != null ? `Overall Rank: #${rank}` : 'Not yet ranked';
    }

    if (profilePictureModal) {
      profilePictureModal.classList.remove('view-hidden');
      setTimeout(() => {
        document.body.classList.add('modal-open');
      }, 10);
    }
  });
}

// ----------------------------------------------------
// FIREBASE PERSISTENCE HELPER ACTIONS
// ----------------------------------------------------
function updateSyncStatus(status) {
  const syncStatusEl = document.getElementById('cloud-sync-status');
  if (!syncStatusEl) return;

  const textEl = syncStatusEl.querySelector('.sync-text');
  const iconEl = syncStatusEl.querySelector('span');

  if (appState.currentView !== 'court-setup') {
    syncStatusEl.style.display = 'inline-flex';
  }

  if (status === 'syncing') {
    syncStatusEl.className = 'sync-status status-syncing';
    textEl.textContent = 'Syncing...';
    iconEl.textContent = 'cloud_sync';
  } else if (status === 'saved') {
    syncStatusEl.className = 'sync-status status-saved';
    textEl.textContent = 'Cloud Synced';
    iconEl.textContent = 'cloud_done';
  } else if (status === 'error') {
    syncStatusEl.className = 'sync-status status-error';
    textEl.textContent = 'Offline';
    iconEl.textContent = 'cloud_off';
  } else if (status === 'connecting') {
    syncStatusEl.className = 'sync-status status-syncing';
    textEl.textContent = 'Connecting...';
    iconEl.textContent = 'cloud_sync';
  } else if (status === 'new') {
    syncStatusEl.className = 'sync-status status-saved';
    textEl.textContent = 'Ready';
    iconEl.textContent = 'cloud';
  }
}

function debouncedSaveStateToCloud() {
  updateSyncStatus('syncing');
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    saveStateToCloud();
  }, 1000);
}

async function saveStateToCloud() {
  const cloudSaveBtn = document.getElementById('btn-cloud-save');

  let originalHtml = '';
  if (cloudSaveBtn) {
    originalHtml = cloudSaveBtn.innerHTML;
    cloudSaveBtn.disabled = true;
    cloudSaveBtn.innerHTML = `
      <span class="material-symbols-outlined" style="font-size: 16px; animation: pulse 1s infinite ease-in-out;">sync</span>
      Saving...
    `;
  }
  updateSyncStatus('syncing');

  try {
    const serializedState = {
      currentView: appState.currentView,
      currentStage: appState.currentStage,
      draftingStyle: appState.draftingStyle || 'snake',
      seedingLogic: appState.seedingLogic || 'score-based',
      stage1Courts: appState.stage1Courts,
      stage2ViewingQualifying: appState.stage2ViewingQualifying,
      stage2PreviewTiers: appState.stage2PreviewTiers,
      courts: JSON.parse(JSON.stringify(appState.courts)),
      selectedCourtNumber: appState.selectedCourtNumber,
      viewingRound: appState.viewingRound,
      entryState: JSON.parse(JSON.stringify(appState.entryState)),
      avatars: appState.avatars || {},
      playerProfiles: appState.playerProfiles || {},
      reclubMeet: appState.reclubMeet || null
    };

    await setDoc(mixerDocRef, serializedState);

    updateSyncStatus('saved');
    if (cloudSaveBtn) {
      cloudSaveBtn.innerHTML = `
        <span class="material-symbols-outlined" style="font-size: 16px; color: var(--green);">check_circle</span>
        Saved!
      `;

      setTimeout(() => {
        cloudSaveBtn.disabled = false;
        cloudSaveBtn.innerHTML = originalHtml;
      }, 2000);
    }
  } catch (error) {
    console.error("Firestore cloud save error:", error);
    updateSyncStatus('error');
    if (cloudSaveBtn) {
      cloudSaveBtn.disabled = false;
      cloudSaveBtn.innerHTML = originalHtml;
    }
  }
}

// Modal Logic for Save Game
function showSaveGameModal(btnElement) {
  const modal = document.getElementById('save-game-modal');
  const input = document.getElementById('save-game-name-input');
  const cancelBtn = document.getElementById('save-game-cancel');
  const confirmBtn = document.getElementById('save-game-confirm');
  
  if (!modal) return;
  
  input.value = (appState.reclubMeet && appState.reclubMeet.name) ? appState.reclubMeet.name : '';
  modal.classList.remove('view-hidden');
  document.body.classList.add('modal-open');
  
  // Need a small timeout for focus to work after display block
  setTimeout(() => input.focus(), 50);
  
  const closeHandler = () => {
    modal.classList.add('view-hidden');
    document.body.classList.remove('modal-open');
    cleanup();
  };
  
  const confirmHandler = () => {
    const gameName = input.value.trim();
    modal.classList.add('view-hidden');
    document.body.classList.remove('modal-open');
    saveGameToHistory(btnElement, gameName);
    cleanup();
  };
  
  const cleanup = () => {
    cancelBtn.removeEventListener('click', closeHandler);
    confirmBtn.removeEventListener('click', confirmHandler);
  };
  
  cancelBtn.addEventListener('click', closeHandler);
  confirmBtn.addEventListener('click', confirmHandler);
}

async function saveGameToHistory(btnElement, gameName) {
  let originalHtml = '';
  if (btnElement) {
    originalHtml = btnElement.innerHTML;
    btnElement.disabled = true;
    btnElement.innerHTML = `
      <span class="material-symbols-outlined" style="font-size: 16px; animation: pulse 1s infinite ease-in-out;">sync</span>
      Saving...
    `;
  }

  try {
    const timestamp = Date.now();
    const historyId = timestamp.toString();
    const serializedState = {
      savedAt: timestamp,
      currentView: appState.currentView,
      currentStage: appState.currentStage,
      stage1Courts: appState.stage1Courts,
      stage2ViewingQualifying: appState.stage2ViewingQualifying,
      stage2PreviewTiers: appState.stage2PreviewTiers,
      courts: JSON.parse(JSON.stringify(appState.courts)),
      selectedCourtNumber: appState.selectedCourtNumber,
      viewingRound: appState.viewingRound,
      entryState: JSON.parse(JSON.stringify(appState.entryState)),
      avatars: appState.avatars || {},
      playerProfiles: appState.playerProfiles || {},
      reclubMeet: appState.reclubMeet || null,
      gameName: gameName || (appState.reclubMeet && appState.reclubMeet.name) || "Tournament Snapshot"
    };

    const historyDocRef = doc(db, "mixers_history", historyId);
    await setDoc(historyDocRef, serializedState);

    if (btnElement) {
      btnElement.innerHTML = `
        <span class="material-symbols-outlined" style="font-size: 16px; color: var(--green);">check_circle</span>
        Saved to History!
      `;
      setTimeout(() => {
        btnElement.disabled = false;
        btnElement.innerHTML = originalHtml;
      }, 2000);
    }
  } catch (error) {
    console.error("Firestore history save error:", error);
    if (btnElement) {
      btnElement.disabled = false;
      btnElement.innerHTML = originalHtml;
    }
    alert("Error saving game to history. Please check console.");
  }
}

async function resetMixer() {
  const resetBtn = document.getElementById('btn-reset-mixer');
  const originalHtml = resetBtn.innerHTML;
  resetBtn.disabled = true;
  resetBtn.innerHTML = `
    <span class="material-symbols-outlined" style="font-size: 16px; animation: pulse 1s infinite ease-in-out;">sync</span>
    Clearing...
  `;

  // Reset local state to default
  appState.currentView = 'court-setup';
  appState.currentStage = 1;
  appState.draftingStyle = 'snake';
  appState.seedingLogic = 'score-based';
  appState.stage1Courts = null;
  appState.stage2ViewingQualifying = false;
  appState.stage2PreviewTiers = [];
  appState.selectedCourtNumber = 1;
  appState.viewingRound = 1;
  const existingCourts = appState.courts || [];
  appState.courts = Array.from({ length: 6 }, (_, i) => {
    const courtNum = i + 1;
    const existing = existingCourts.find(c => c.courtNumber === courtNum);
    return {
      courtNumber: courtNum,
      courtName: existing ? (existing.courtName || '') : '',
      isActive: false,
      players: [],
      matches: [],
      activeRound: 1
    };
  });

  for (let i = 1; i <= 6; i++) {
    appState.entryState[i] = {
      names: ['', '', '', ''],
      count: 4
    };
  }

  // Clear reserves bench
  appState.entryState.bench = {
    names: [],
    count: 0
  };
  appState.avatars = {}; // Clear avatars map locally
  appState.playerProfiles = {};
  appState.reclubMeet = null;


  try {
    await setDoc(mixerDocRef, {
      currentView: 'court-setup',
      currentStage: 1,
      draftingStyle: 'snake',
      seedingLogic: 'score-based',
      stage1Courts: null,
      stage2ViewingQualifying: false,
      stage2PreviewTiers: [],
      courts: JSON.parse(JSON.stringify(appState.courts)),
      selectedCourtNumber: 1,
      viewingRound: 1,
      entryState: JSON.parse(JSON.stringify(appState.entryState)),
      avatars: {},
      playerProfiles: {},
      reclubMeet: null
    });

    resetBtn.disabled = false;
    resetBtn.innerHTML = originalHtml;

    updateSyncStatus('new');
    navigateTo('court-setup');
  } catch (error) {
    console.error("Firestore cloud reset error:", error);
    updateSyncStatus('error');
    resetBtn.disabled = false;
    resetBtn.innerHTML = originalHtml;
    alert("Cloud error while resetting. Local state has been reset.");
    navigateTo('court-setup');
  }
}

// ----------------------------------------------------
// MULTI-STAGE TOURNAMENT FLOW LOGIC
// ----------------------------------------------------
function checkStage1Completion() {
  if (appState.currentStage !== 1) return false;
  const activeCourts = appState.courts.filter(c => c.isActive);
  if (activeCourts.length === 0) return false;

  // Every match on every active court must be completed
  return activeCourts.every(court => {
    return court.matches.length > 0 && court.matches.every(m => m.isCompleted);
  });
}

function launchFinalStageAutomatically() {
  const TIER_NAMES = ["Gold Tier", "Silver Tier", "Bronze Tier", "Copper Tier", "Iron Tier", "Slate Tier"];
  const allPlayers = [];

  const sourceCourtsForSeeding = (appState.currentStage === 2 && appState.stage1Courts)
    ? appState.stage1Courts
    : appState.courts;

  // Gather and seed all players from Stage 1 active courts
  sourceCourtsForSeeding.filter(c => c.isActive).forEach(court => {
    // Sort this court using standardized tiebreakers (totalScore DESC, pointsPlayed DESC, initialIndex ASC)
    const sorted = [...court.players].sort(comparePlayersByStanding);

    sorted.forEach((p, idx) => {
      allPlayers.push({
        name: p.name,
        stage1Score: p.totalScore || 0,
        courtNumber: court.courtNumber,
        courtRank: idx + 1,
        pointsPlayed: p.pointsPlayed || 0,
        initialIndex: p.initialIndex ?? 0
      });
    });
  });

  // Seeding sort order based on selected seedingLogic
  if (appState.seedingLogic === 'rank-based') {
    // 1. Lower court rank first (e.g. all Rank 1s seed higher than Rank 2s)
    // 2. Standardized tiebreakers: stage1Score DESC, pointsPlayed DESC, initialIndex ASC
    allPlayers.sort((a, b) => {
      if (a.courtRank !== b.courtRank) {
        return a.courtRank - b.courtRank;
      }
      if (b.stage1Score !== a.stage1Score) {
        return b.stage1Score - a.stage1Score;
      }
      if (b.pointsPlayed !== a.pointsPlayed) {
        return b.pointsPlayed - a.pointsPlayed;
      }
      return a.initialIndex - b.initialIndex;
    });
  } else {
    // Standardized tiebreakers: stage1Score DESC, pointsPlayed DESC, initialIndex ASC
    allPlayers.sort((a, b) => {
      if (b.stage1Score !== a.stage1Score) {
        return b.stage1Score - a.stage1Score;
      }
      if (b.pointsPlayed !== a.pointsPlayed) {
        return b.pointsPlayed - a.pointsPlayed;
      }
      return a.initialIndex - b.initialIndex;
    });
  }

  // Partition into optimal tier sizes for Stage 2
  const activeStage1Courts = sourceCourtsForSeeding.filter(c => c.isActive);
  const maxCourts = activeStage1Courts.length > 0 ? activeStage1Courts.length : 4;
  const partition = findOptimalPartition(allPlayers.length, maxCourts);
  if (!partition) {
    alert("Error: Mathematically unable to partition " + allPlayers.length + " players into groups of 4, 5, 6, 7, or 8.");
    return;
  }

  let playerIdx = 0;
  const tiers = partition.map((size, tierIdx) => {
    const tierPlayers = [];
    for (let j = 0; j < size; j++) {
      tierPlayers.push({
        ...allPlayers[playerIdx++],
        seedRank: playerIdx
      });
    }
    return {
      tierName: TIER_NAMES[tierIdx] || `Tier ${tierIdx + 1}`,
      players: tierPlayers
    };
  });

  // Archive Stage 1 courts and scores ONLY when transitioning from Stage 1 (preserve archive on Stage 2 re-seed)
  if (appState.currentStage !== 2 || !appState.stage1Courts) {
    appState.stage1Courts = JSON.parse(JSON.stringify(appState.courts));
  }

  // Deactivate all courts first
  appState.courts.forEach(c => {
    c.isActive = false;
    c.players = [];
    c.matches = [];
    c.activeRound = 1;
  });

  // Setup Stage 2 tiered courts
  tiers.forEach((tier, tierIdx) => {
    const courtNum = tierIdx + 1;
    const court = appState.courts[tierIdx];
    court.isActive = true;

    // Initialize new Player structures starting at 0, stable indices
    court.players = tier.players.map((p, pIdx) => new Player(p.name, pIdx));

    // Set entryState caches just in case they switch screens
    appState.entryState[courtNum] = {
      names: tier.players.map(p => p.name),
      count: tier.players.length
    };

    // Build Stage 2 Double Round-Robin pairings for this tier
    generatePairingsForCourt(court);
  });

  appState.currentStage = 2;
  appState.stage2ViewingQualifying = false;
  appState.selectedCourtNumber = 1;
  appState.viewingRound = 1;
  appState.overviewViewStage = 2;

  // Save new Final Stage to Cloud!
  saveStateToCloud();
}

function advanceToStage2() {
  const TIER_NAMES = ["Gold Tier", "Silver Tier", "Bronze Tier", "Copper Tier", "Iron Tier", "Slate Tier"];
  const allPlayers = [];

  // Gather and seed all players from Stage 1 active courts
  appState.courts.filter(c => c.isActive).forEach(court => {
    // Sort this court using standardized tiebreakers
    const sorted = [...court.players].sort(comparePlayersByStanding);

    sorted.forEach((p, idx) => {
      allPlayers.push({
        name: p.name,
        stage1Score: p.totalScore || 0,
        courtNumber: court.courtNumber,
        courtRank: idx + 1,
        pointsPlayed: p.pointsPlayed || 0,
        initialIndex: p.initialIndex ?? 0
      });
    });
  });

  // Seeding sort order based on selected seedingLogic
  if (appState.seedingLogic === 'rank-based') {
    allPlayers.sort((a, b) => {
      if (a.courtRank !== b.courtRank) {
        return a.courtRank - b.courtRank;
      }
      if (b.stage1Score !== a.stage1Score) {
        return b.stage1Score - a.stage1Score;
      }
      if (b.pointsPlayed !== a.pointsPlayed) {
        return b.pointsPlayed - a.pointsPlayed;
      }
      return a.initialIndex - b.initialIndex;
    });
  } else {
    allPlayers.sort((a, b) => {
      if (b.stage1Score !== a.stage1Score) {
        return b.stage1Score - a.stage1Score;
      }
      if (b.pointsPlayed !== a.pointsPlayed) {
        return b.pointsPlayed - a.pointsPlayed;
      }
      return a.initialIndex - b.initialIndex;
    });
  }

  // Partition into optimal tier sizes for Stage 2
  const activeStage1Courts = appState.courts ? appState.courts.filter(c => c.isActive) : [];
  const maxCourts = activeStage1Courts.length > 0 ? activeStage1Courts.length : 4;
  const partition = findOptimalPartition(allPlayers.length, maxCourts);
  if (!partition) {
    alert("Error: Mathematically unable to partition " + allPlayers.length + " players into groups of 4, 5, 6, 7, or 8.");
    return;
  }

  let playerIdx = 0;
  appState.stage2PreviewTiers = partition.map((size, tierIdx) => {
    const tierPlayers = [];
    for (let j = 0; j < size; j++) {
      tierPlayers.push({
        ...allPlayers[playerIdx++],
        seedRank: playerIdx
      });
    }
    return {
      tierName: TIER_NAMES[tierIdx] || `Tier ${tierIdx + 1}`,
      players: tierPlayers
    };
  });

  // Show preview review Screen 4
  navigateTo('stage2-review');
}

function renderStage2Review() {
  const container = document.getElementById('seeding-tiers-container');
  container.innerHTML = '';

  const iconNames = ["emoji_events", "shield", "workspace_premium", "sports_score", "stars", "military_tech"];
  const themeClasses = ["tier-card-gold", "tier-card-silver", "tier-card-bronze", "tier-card-bronze", "tier-card-bronze", "tier-card-bronze"];

  appState.stage2PreviewTiers.forEach((tier, tierIdx) => {
    const card = document.createElement('div');
    card.className = `card ${themeClasses[tierIdx] || 'tier-card-bronze'}`;

    let playersListHtml = '';
    tier.players.forEach(p => {
      const scorePrefix = p.stage1Score > 0 ? '+' : '';
      playersListHtml += `
        <div class="tier-player-item">
          <span style="font-weight: 700; color: var(--text-primary);">${formatPlayerName(p.name)}</span>
          <span class="seed-badge">
            Rank ${p.courtRank} (${getCourtName(p.courtNumber, 1)}) • ${scorePrefix}${p.stage1Score} diff
          </span>
        </div>
      `;
    });

    card.innerHTML = `
      <h3 class="tier-header-title">
        <span class="material-symbols-outlined">${iconNames[tierIdx] || 'emoji_events'}</span>
        ${tier.tierName}
      </h3>
      <div class="tier-players-list">
        ${playersListHtml}
      </div>
    `;

    container.appendChild(card);
  });
}

function confirmStage2() {
  // Archive Stage 1 courts and scores (preserve existing Stage 1 archive if already in Stage 2)
  if (appState.currentStage !== 2 || !appState.stage1Courts) {
    appState.stage1Courts = JSON.parse(JSON.stringify(appState.courts));
  }

  // Deactivate all courts first
  appState.courts.forEach(c => {
    c.isActive = false;
    c.players = [];
    c.matches = [];
    c.activeRound = 1;
  });

  // Setup Stage 2 tiered courts
  appState.stage2PreviewTiers.forEach((tier, tierIdx) => {
    const courtNum = tierIdx + 1;
    const court = appState.courts[tierIdx];
    court.isActive = true;

    // Initialize new Player structures starting at 0, stable indices
    court.players = tier.players.map((p, pIdx) => new Player(p.name, pIdx));

    // Set entryState caches just in case they switch screens
    appState.entryState[courtNum] = {
      names: tier.players.map(p => p.name),
      count: tier.players.length
    };

    // Build Stage 2 Double Round-Robin pairings for this tier
    generatePairingsForCourt(court);
  });

  appState.currentStage = 2;
  appState.stage2ViewingQualifying = false;
  appState.selectedCourtNumber = 1;
  appState.viewingRound = 1;
  appState.overviewViewStage = 2;

  // Save new Final Stage to Cloud!
  saveStateToCloud();

  // Navigate to Success Screen
  navigateTo('admin-success');
}

// --- ADMIN SUCCESS RENDER ---
function renderAdminSuccess() {
  const activeCourts = appState.courts.filter(c => c.isActive);

  const activeCourtsEl = document.getElementById('success-active-courts-count');
  if (activeCourtsEl) activeCourtsEl.textContent = `${activeCourts.length} Court${activeCourts.length === 1 ? '' : 's'}`;

  // Dynamic header based on stage
  const headerContainer = document.getElementById('success-header-title');
  const subtitleContainer = document.getElementById('success-header-subtitle');
  if (headerContainer && subtitleContainer) {
    if (appState.currentStage === 2) {
      headerContainer.textContent = "Round 2 Launched!";
      subtitleContainer.textContent = "Seeding tiers and real-time scoreboards for Round 2 are now active. Player dashboards are synced!";
    } else {
      headerContainer.textContent = "Tournament Launched!";
      subtitleContainer.textContent = "Court pairings and real-time scoreboards are now active. All player dashboards are synced and running!";
    }
  }
}

// --- GLOBAL LEADERBOARD LOGIC ---
function renderGlobalLeaderboard(sourceCourts) {
  const container = document.getElementById('global-leaderboard-container');
  if (!container) return;

  const TIER_NAMES = ["Gold Tier", "Silver Tier", "Bronze Tier", "Copper Tier", "Iron Tier", "Slate Tier"];

  // Handle Stage 2 segmented toggle switcher
  const toggleContainer = document.getElementById('leaderboard-stage-toggle-container');
  const btnCumulative = document.getElementById('btn-leaderboard-cumulative');
  const btnStage2 = document.getElementById('btn-leaderboard-stage2');
  const btnStage1 = document.getElementById('btn-leaderboard-stage1');
  const subtitle = document.getElementById('leaderboard-subtitle');

  if (appState.currentStage === 2) {
    if (toggleContainer) toggleContainer.style.display = 'flex';

    const mode = appState.leaderboardViewMode;

    if (btnCumulative) {
      btnCumulative.classList.toggle('active', mode === 'cumulative');
    }
    if (btnStage2) {
      btnStage2.classList.toggle('active', mode === 'stage2');
    }
    if (btnStage1) {
      btnStage1.classList.toggle('active', mode === 'stage1');
    }

    if (subtitle) {
      if (mode === 'cumulative') {
        subtitle.textContent = "All players sorted by cumulative total score (Round 1 + Round 2).";
      } else if (mode === 'stage2') {
        subtitle.textContent = "All players sorted by Round 2 total score.";
      } else {
        subtitle.textContent = "All players sorted by Round 1 total score.";
      }
    }

    // Bind listeners
    if (btnCumulative && !btnCumulative.onclick) {
      btnCumulative.onclick = () => {
        appState.leaderboardViewMode = 'cumulative';
        render();
      };
    }
    if (btnStage2 && !btnStage2.onclick) {
      btnStage2.onclick = () => {
        appState.leaderboardViewMode = 'stage2';
        render();
      };
    }
    if (btnStage1 && !btnStage1.onclick) {
      btnStage1.onclick = () => {
        appState.leaderboardViewMode = 'stage1';
        render();
      };
    }
  } else {
    if (toggleContainer) toggleContainer.style.display = 'none';
    if (subtitle) subtitle.textContent = "All players sorted by total score.";
  }

  let allPlayers = [];

  // Aggregate players based on active mode
  if (appState.currentStage === 2 && appState.leaderboardViewMode === 'cumulative') {
    // 1. Gather all players from Stage 1 archived courts (keyed by normalized clean name)
    const stage1Map = new Map();
    if (appState.stage1Courts) {
      appState.stage1Courts.forEach(court => {
        if (court.isActive && court.players) {
          court.players.forEach(p => {
            const pKey = normalizePlayerKey(p.name) || p.name;
            stage1Map.set(pKey, {
              name: p.name,
              totalScore: p.totalScore || 0,
              pointsPlayed: p.pointsPlayed || 0,
              initialIndex: p.initialIndex ?? 0,
              qualifyingCourt: court.courtNumber,
              avatar: p.avatar
            });
          });
        }
      });
    }

    // 2. Gather players from Stage 2 tiered courts and merge them
    if (appState.courts) {
      appState.courts.forEach(court => {
        if (court.isActive && court.players) {
          court.players.forEach(p => {
            const pKey = normalizePlayerKey(p.name) || p.name;
            const s1 = stage1Map.get(pKey) || { totalScore: 0, pointsPlayed: 0, qualifyingCourt: null, avatar: '' };
            allPlayers.push({
              name: p.name,
              totalScore: s1.totalScore + (p.totalScore || 0),
              pointsPlayed: s1.pointsPlayed + (p.pointsPlayed || 0),
              initialIndex: p.initialIndex ?? 0,
              courtNumber: court.courtNumber, // current Stage 2 court for tier display
              qualifyingCourt: s1.qualifyingCourt,
              isCumulative: true,
              avatar: p.avatar || s1.avatar
            });
          });
        }
      });
    }
  } else {
    // Standard single stage view
    const targetCourts = (appState.currentStage === 2 && appState.leaderboardViewMode === 'stage1')
      ? appState.stage1Courts
      : appState.courts;

    if (targetCourts && Array.isArray(targetCourts)) {
      targetCourts.forEach(court => {
        if (court.isActive && court.players && Array.isArray(court.players)) {
          court.players.forEach(p => {
            if (!allPlayers.some(existing => existing.name === p.name)) {
              allPlayers.push({
                name: p.name,
                totalScore: p.totalScore || 0,
                courtNumber: court.courtNumber,
                pointsPlayed: p.pointsPlayed || 0,
                initialIndex: p.initialIndex ?? 0,
                isCumulative: false,
                avatar: p.avatar
              });
            }
          });
        }
      });
    }
  }

  // Standardized tiebreakers: totalScore DESC, pointsPlayed DESC, initialIndex ASC
  allPlayers.sort(comparePlayersByStanding);

  if (allPlayers.length === 0) {
    container.innerHTML = `<div class="empty-state" style="padding: 40px; text-align: center; color: var(--text-secondary); font-size: 14px;">No players found in the system yet.</div>`;
    return;
  }

  const leaderboardRankStage = (appState.currentStage === 2 && appState.leaderboardViewMode === 'stage1') ? 1 : appState.currentStage;

  container.innerHTML = allPlayers.map((p, index) => {
    let rankColor = 'var(--text-secondary)';
    let trophyIcon = '';

    if (index === 0) { rankColor = 'gold'; trophyIcon = '<span class="material-symbols-outlined" style="color: gold; font-size: 16px;">emoji_events</span>'; }
    else if (index === 1) { rankColor = 'silver'; trophyIcon = '<span class="material-symbols-outlined" style="color: silver; font-size: 16px;">emoji_events</span>'; }
    else if (index === 2) { rankColor = '#cd7f32'; trophyIcon = '<span class="material-symbols-outlined" style="color: #cd7f32; font-size: 16px;">emoji_events</span>'; }

    let subtitleHtml = '';
    if (p.isCumulative) {
      const tierName = (TIER_NAMES[p.courtNumber - 1] || `Tier ${p.courtNumber}`).replace(/\s*tier/gi, '');
      const courtName = getCourtName(p.courtNumber, 2);
      subtitleHtml = `${courtName} (${tierName}) • Group ${getCourtName(p.qualifyingCourt, 1)}`;
    } else {
      const courtName = getCourtName(p.courtNumber, 2);
      const tierName = (TIER_NAMES[p.courtNumber - 1] || `Tier ${p.courtNumber}`).replace(/\s*tier/gi, '');
      subtitleHtml = (appState.currentStage === 2 && appState.leaderboardViewMode !== 'stage1')
        ? `${courtName} (${tierName})`
        : getCourtName(p.courtNumber, 1);
    }

    const scoreLabel = p.totalScore > 0 ? `+${p.totalScore}` : `${p.totalScore}`;

    return `
      <div class="leaderboard-item" style="display: flex; justify-content: space-between; align-items: center; padding: 16px 12px; border-bottom: 1px solid rgba(255,255,255,0.05);">
        <div style="display: flex; align-items: center; gap: 14px; min-width: 0; flex-grow: 1; padding-right: 12px;">
          <div style="width: 28px; text-align: center; font-weight: 800; color: ${rankColor}; font-size: 16px; flex-shrink: 0;">
            ${index + 1}
          </div>
          ${renderPlayerAvatar(p, 32, leaderboardRankStage)}
          <div style="display: flex; flex-direction: column; min-width: 0; flex-grow: 1;">
            <div style="font-weight: 700; font-size: 15px; display: flex; align-items: center; gap: 6px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
              ${escapeHtmlText(formatPlayerName(p.name))} ${trophyIcon}
            </div>
            <div style="font-size: 11px; color: var(--text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
              ${escapeHtmlText(subtitleHtml)}
            </div>
          </div>
        </div>
        <div style="display: flex; flex-direction: column; align-items: flex-end; flex-shrink: 0;">
          <div style="font-weight: 800; color: var(--neon); font-size: 16px;">${scoreLabel} pts</div>
          <div style="font-size: 10px; color: var(--text-secondary);">${p.pointsPlayed} total pts</div>
        </div>
      </div>
    `;
  }).join('');
}

// --- ALL COURTS OVERVIEW LOGIC ---
function renderOverview() {
  const container = document.getElementById('overview-grid-container');
  if (!container) return;

  const toggleContainer = document.getElementById('overview-stage-toggle-container');
  const btnOverviewStage1 = document.getElementById('btn-overview-stage1');
  const btnOverviewStage2 = document.getElementById('btn-overview-stage2');
  const overviewTitle = document.getElementById('overview-title');

  // Determine stage to view
  if (appState.overviewViewStage === null) {
    appState.overviewViewStage = appState.currentStage;
  }

  const viewingStage = appState.overviewViewStage;

  if (appState.currentStage === 2) {
    if (toggleContainer) toggleContainer.style.display = 'flex';
    if (btnOverviewStage1) {
      btnOverviewStage1.classList.toggle('active', viewingStage === 1);
    }
    if (btnOverviewStage2) {
      btnOverviewStage2.classList.toggle('active', viewingStage === 2);
    }

    if (btnOverviewStage1 && !btnOverviewStage1.onclick) {
      btnOverviewStage1.onclick = () => {
        appState.overviewViewStage = 1;
        render();
      };
    }
    if (btnOverviewStage2 && !btnOverviewStage2.onclick) {
      btnOverviewStage2.onclick = () => {
        appState.overviewViewStage = 2;
        render();
      };
    }
  } else {
    if (toggleContainer) toggleContainer.style.display = 'none';
    appState.overviewViewStage = 1;
  }

  if (overviewTitle) {
    if (viewingStage === 2) {
      overviewTitle.textContent = 'Live Courts Summary (Round 2)';
    } else if (appState.currentStage === 2) {
      overviewTitle.textContent = 'Courts Summary (Round 1 • Completed)';
    } else {
      overviewTitle.textContent = 'Live Courts Summary (Round 1)';
    }
  }

  const sourceCourts = (viewingStage === 1 && appState.currentStage === 2)
    ? appState.stage1Courts
    : appState.courts;

  const activeCourts = sourceCourts ? sourceCourts.filter(c => c && c.isActive) : [];

  if (activeCourts.length === 0) {
    container.innerHTML = `<div style="text-align: center; color: var(--text-secondary); width: 100%; padding: 40px 0;">No active courts found for Round ${viewingStage}.</div>`;
    return;
  }

  const TIER_NAMES = ["Gold Tier", "Silver Tier", "Bronze Tier", "Copper Tier", "Iron Tier", "Slate Tier"];
  const globalRanks = getGlobalRanksMap(sourceCourts);

  container.innerHTML = '';

  activeCourts.forEach(court => {
    const courtNumber = court.courtNumber;
    const courtDisplayName = court.courtName || `Court ${courtNumber}`;
    
    let subtitleHtml = '';
    if (viewingStage === 2) {
      const tierName = TIER_NAMES[courtNumber - 1] || `Tier ${courtNumber}`;
      subtitleHtml = `<span class="overview-court-tier">${tierName}</span>`;
    } else {
      subtitleHtml = `<span class="overview-court-tier">Round 1</span>`;
    }

    // 1. Render Court Matches
    let matchesHtml = '';
    if (court.matches && court.matches.length > 0) {
      court.matches.forEach((m, idx) => {
        const gameNum = idx + 1;
        const isActive = gameNum === court.activeRound;
        
        let statusHtml = '';
        if (m.isCompleted) {
          statusHtml = `<span style="font-size: 10px; font-weight: 700; color: var(--green); background: var(--green-bg); padding: 2px 8px; border-radius: 4px;">Completed</span>`;
        } else if (isActive) {
          statusHtml = `<span style="font-size: 10px; font-weight: 700; color: var(--neon); background: var(--neon-glow); padding: 2px 8px; border-radius: 4px; display: inline-flex; align-items: center; gap: 4px;"><span class="pulse-dot" style="width: 5px; height: 5px;"></span>In Progress</span>`;
        } else {
          statusHtml = `<span class="overview-status-pending">Pending</span>`;
        }

        const team1Bold = m.isCompleted && (m.team1Score > m.team2Score);
        const team2Bold = m.isCompleted && (m.team2Score > m.team1Score);
        const team1Label = `${formatPlayerName(m.team1Player1.name)} / ${formatPlayerName(m.team1Player2.name)}`;
        const team2Label = `${formatPlayerName(m.team2Player1.name)} / ${formatPlayerName(m.team2Player2.name)}`;

        matchesHtml += `
          <div class="overview-match-card clickable" data-court-number="${courtNumber}" data-match-index="${idx}">
            <div class="overview-match-header">
              <div style="display: flex; align-items: center; gap: 8px;">
                <span class="overview-match-game-num">Game ${gameNum}</span>
                ${statusHtml}
              </div>
              <div class="overview-match-action">
                <span class="material-symbols-outlined" style="font-size: 16px;">${m.isCompleted ? 'edit_square' : 'add_circle'}</span>
              </div>
            </div>
            
            <div style="display: flex; flex-direction: column; gap: 6px; margin-top: 4px;">
              <!-- Team 1 -->
              <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;">
                <div style="display: flex; align-items: center; gap: 6px; min-width: 0; flex-grow: 1;">
                  <div style="display: flex; gap: 2px; flex-shrink: 0;">
                    ${renderPlayerAvatar(m.team1Player1, 18, viewingStage)}
                    ${renderPlayerAvatar(m.team1Player2, 18, viewingStage)}
                  </div>
                  <span title="${escapeHtmlText(team1Label)}" style="font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: ${team1Bold ? '800' : '500'}; color: ${team1Bold ? 'var(--text-primary)' : 'var(--text-secondary)'};">
                    ${escapeHtmlText(team1Label)}
                  </span>
                </div>
                ${m.isCompleted ? `<span style="font-size: 13px; font-weight: 800; font-family: monospace; color: ${team1Bold ? 'var(--neon)' : 'var(--text-secondary)'};">${m.team1Score}</span>` : ''}
              </div>

              <!-- Team 2 -->
              <div style="display: flex; justify-content: space-between; align-items: center; gap: 8px;">
                <div style="display: flex; align-items: center; gap: 6px; min-width: 0; flex-grow: 1;">
                  <div style="display: flex; gap: 2px; flex-shrink: 0;">
                    ${renderPlayerAvatar(m.team2Player1, 18, viewingStage)}
                    ${renderPlayerAvatar(m.team2Player2, 18, viewingStage)}
                  </div>
                  <span title="${escapeHtmlText(team2Label)}" style="font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: ${team2Bold ? '800' : '500'}; color: ${team2Bold ? 'var(--text-primary)' : 'var(--text-secondary)'};">
                    ${escapeHtmlText(team2Label)}
                  </span>
                </div>
                ${m.isCompleted ? `<span style="font-size: 13px; font-weight: 800; font-family: monospace; color: ${team2Bold ? 'var(--neon)' : 'var(--text-secondary)'};">${m.team2Score}</span>` : ''}
              </div>
            </div>
          </div>
        `;
      });
    } else {
      matchesHtml = `<p style="color: var(--text-secondary); text-align: center; font-size: 12px; padding: 12px 0;">No matches scheduled.</p>`;
    }

    // 2. Render Court Standings
    let standingsHtml = '';
    if (court.players && court.players.length > 0) {
      const sortedPlayers = [...court.players].sort(comparePlayersByStanding);

      sortedPlayers.forEach((player, idx) => {
        const globalRank = globalRanks.get(player.name) || '-';
        
        // Find matches player played on this court
        const playerMatches = (court.matches || []).filter(m =>
          m.team1Player1.name === player.name ||
          m.team1Player2.name === player.name ||
          m.team2Player1.name === player.name ||
          m.team2Player2.name === player.name
        );

        const diffs = [];
        const maxGames = playerMatches.length > 0 ? playerMatches.length : 4;
        for (let i = 0; i < maxGames; i++) {
          if (i < playerMatches.length) {
            const match = playerMatches[i];
            if (match.isCompleted) {
              const isTeam1 = (match.team1Player1.name === player.name || match.team1Player2.name === player.name);
              const diff = isTeam1 ? (match.team1Score - match.team2Score) : (match.team2Score - match.team1Score);
              diffs.push(diff);
            } else {
              diffs.push('-');
            }
          } else {
            diffs.push('-');
          }
        }

        const hasPlayedAny = playerMatches.some(m => m.isCompleted);
        const groupRank = hasPlayedAny ? (idx + 1) : '-';

        // Format game pills HTML
        let pillsHtml = '';
        diffs.forEach(diff => {
          if (diff === '-') {
            pillsHtml += `<div class="game-pill neutral">-</div>`;
          } else if (diff > 0) {
            pillsHtml += `<div class="game-pill positive">+${diff}</div>`;
          } else if (diff < 0) {
            pillsHtml += `<div class="game-pill negative">${diff}</div>`;
          } else {
            pillsHtml += `<div class="game-pill neutral">0</div>`;
          }
        });

        let totalClass = 'neutral';
        let totalVal = '0';
        if (player.totalScore > 0) {
          totalClass = 'positive';
          totalVal = `+${player.totalScore}`;
        } else if (player.totalScore < 0) {
          totalClass = 'negative';
          totalVal = `${player.totalScore}`;
        }

        const groupRankHtml = hasPlayedAny
          ? `<span class="overview-standing-rank">#${groupRank}</span>`
          : '';
        const subRankHtml = globalRank !== '-'
          ? `<span class="overview-standing-subrank">Overall #${globalRank}</span>`
          : '';

        standingsHtml += `
          <div class="overview-standing-card">
            <div class="overview-standing-top">
              <div class="overview-standing-user-info">
                ${groupRankHtml}
                ${renderPlayerAvatar(player, 20, viewingStage)}
                <div class="overview-standing-names">
                  <span class="overview-standing-name">${escapeHtmlText(formatPlayerName(player.name))}</span>
                  ${subRankHtml}
                </div>
              </div>
              <span class="grid-player-total-badge ${totalClass}" style="font-size: 10px; padding: 2px 6px; border-radius: 6px; white-space: nowrap;">${totalVal} pts</span>
            </div>
            <div class="overview-standing-bottom">
              <span class="overview-games-label">GAMES:</span>
              <div class="overview-games-pills">
                ${pillsHtml}
              </div>
            </div>
          </div>
        `;
      });
    } else {
      standingsHtml = `<p style="color: var(--text-secondary); text-align: center; font-size: 12px; padding: 12px 0;">No standings available.</p>`;
    }

    const column = document.createElement('div');
    column.className = 'overview-court-column';
    column.innerHTML = `
      <div class="overview-court-header">
        <h3 class="overview-court-title">${escapeHtmlText(courtDisplayName)}</h3>
        ${subtitleHtml}
      </div>
      
      <div class="overview-court-body">
        <div class="overview-matches-section">
          <div style="font-size: 11px; font-weight: 800; color: var(--text-secondary); text-transform: uppercase; letter-spacing: 0.5px;">Matches</div>
          ${matchesHtml}
        </div>
        
        <div class="overview-standings-section">
          <div class="overview-standings-title">Standings</div>
          <div class="overview-standings-list">
            ${standingsHtml}
          </div>
        </div>
      </div>
    `;

    container.appendChild(column);
  });

  // Attach click listeners to match cards in Overview
  container.querySelectorAll('.overview-match-card.clickable').forEach(card => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('.clickable-avatar')) return;

      const cNum = parseInt(card.dataset.courtNumber, 10);
      const mIdx = parseInt(card.dataset.matchIndex, 10);
      const targetCourt = sourceCourts.find(c => c.courtNumber === cNum);
      const match = targetCourt && targetCourt.matches ? targetCourt.matches[mIdx] : null;
      if (!match) return;

      appState.modal.open = true;
      appState.modal.courtNumber = cNum;
      appState.modal.matchIndex = mIdx;
      appState.modal.isStage1Archive = (viewingStage === 1 && appState.currentStage === 2);

      if (match.isCompleted) {
        appState.modal.score1 = match.team1Score;
        appState.modal.score2 = match.team2Score;
      } else {
        appState.modal.score1 = 0;
        appState.modal.score2 = 0;
      }

      render();
    });
  });
}

// --- PREMIUM TOAST HELPER ---
function showPremiumToast(message) {
  let toast = document.getElementById('premium-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'premium-toast';
    toast.style.position = 'fixed';
    toast.style.top = '24px';
    toast.style.left = '50%';
    toast.style.transform = 'translateX(-50%) translateY(-20px)';
    toast.style.opacity = '0';
    toast.style.transition = 'all 0.4s cubic-bezier(0.16, 1, 0.3, 1)';
    toast.style.background = 'var(--surface-highest)';
    toast.style.backdropFilter = 'blur(20px) saturate(200%)';
    toast.style.border = '1px solid var(--border-gloss)';
    toast.style.borderRadius = '16px';
    toast.style.padding = '12px 20px';
    toast.style.color = 'var(--text-primary)';
    toast.style.fontSize = '13px';
    toast.style.fontWeight = '500';
    toast.style.zIndex = '999999';
    toast.style.boxShadow = '0 10px 30px rgba(0, 0, 0, 0.15), 0 0 15px var(--neon-glow)';
    toast.style.display = 'flex';
    toast.style.alignItems = 'center';
    toast.style.gap = '8px';
    toast.style.pointerEvents = 'none';
    document.body.appendChild(toast);
  }

  toast.innerHTML = `
    <span class="material-symbols-outlined" style="color: var(--neon); font-size: 18px;">info</span>
    <span>${escapeHtmlText(message)}</span>
  `;

  // Trigger transition
  setTimeout(() => {
    toast.style.transform = 'translateX(-50%) translateY(0)';
    toast.style.opacity = '1';
  }, 10);

  // Hide after delay
  setTimeout(() => {
    toast.style.transform = 'translateX(-50%) translateY(-20px)';
    toast.style.opacity = '0';
  }, 3500);
}

// ----------------------------------------------------
// AI MAGIC AUTO-FILL & SNAKE DRAFT BALANCING
// ----------------------------------------------------

function getCourtAverageDUPR(namesArray) {
  if (!namesArray || namesArray.length === 0) return 0;
  let totalDupr = 0;
  let count = 0;
  namesArray.forEach(name => {
    if (name && name.trim() !== '') {
      // Find DUPR suffix in the name, e.g. (3.42) or (2.312)
      const match = name.match(/\((\d+(?:\.\d+)?)\)/);
      if (match) {
        totalDupr += parseFloat(match[1]);
      } else {
        totalDupr += 2.50; // Fallback unrated players to 2.50 if name has content
      }
      count++;
    }
  });
  return count > 0 ? totalDupr / count : 0;
}

function convertFileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let width = img.width;
        let height = img.height;
        const maxDim = 1500;

        if (width > height && width > maxDim) {
          height = Math.round((height * maxDim) / width);
          width = maxDim;
        } else if (height > maxDim) {
          width = Math.round((width * maxDim) / height);
          height = maxDim;
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);

        // Compress as JPEG
        const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
        resolve({
          base64: dataUrl.split(',')[1],
          canvas: canvas
        });
      };
      img.onerror = reject;
      img.src = e.target.result;
    };
    reader.onerror = (error) => reject(error);
    reader.readAsDataURL(file);
  });
}

async function extractPlayersAndDUPRFromImages(imageDataList) {
  appState.avatars = {};
  let savedKey = localStorage.getItem('ai_api_key') || '';
  if (savedKey.trim().startsWith('sk-')) {
    savedKey = '';
    localStorage.removeItem('ai_api_key');
  }
  const savedProvider = 'gemini';
  localStorage.setItem('ai_provider', 'gemini');
  const base64Images = imageDataList.map(img => img.base64);

  const promptText = `You are a highly accurate pickleball registration and leaderboard transcription AI. Your task is to extract player names and DUPR ratings from the provided screenshot of player profiles.

To ensure 100% accuracy and prevent vertical shifting or column alignment errors, you MUST follow this programmatic execution loop:

=========================================
LOOP STEP 1: COLUMN/TRACK CALIBRATION
=========================================
1. Locate the very first row of players at the top of the grid.
2. Identify the names of these 4 players from left to right.
3. Define the 4 vertical tracks/columns based on these 4 player positions:
   - Track 1: Below the 1st player (leftmost column)
   - Track 2: Below the 2nd player
   - Track 3: Below the 3rd player
   - Track 4: Below the 4th player (rightmost column)

=========================================
LOOP STEP 2: SYSTEMATIC TRANSCRIPTION LOOP
=========================================
Iterate through the grid systematically row-by-row (from top to bottom), and for each row, loop through columns 1 to 4 (from left to right).

For each grid slot [Row R, Column C]:
1. **Identify**: Check if there is an active player profile card.
   - Include ALL players who have a name displayed below their avatar circle.
   - IMPORTANT: Include slots that have a yellow "Reserved" or padlock icon if there is a player name written underneath (e.g. "Mama Janet Lye"). These are confirmed reserved players.
   - ONLY ignore truly empty placeholder/invitation slots with no player name (e.g. slots showing an empty grey/dashed circle with no name, '+', 'Add Player', or 'Invite').
2. **Extract Name**: Read the player's name.
   - Join names spanning multiple lines (e.g. "Kris" + "Cherlynn's +1" -> "Kris Cherlynn's +1").
   - Strip status labels like "Friend", "Paid", "Going", "Invited", "Co-host", or "Reserved" if attached as a status tag. The actual person's name is the player name.
   - Keep guest indicators like "+1".
3. **Isolate Track & Find DUPR Badge**:
   - Locate the blue DUPR badge for the player.
   - CRITICAL ALIGNMENT RULE: The DUPR badge MUST be directly underneath the player's name within the same vertical Track C.
   - LANE-JUMPING IS STRICTLY FORBIDDEN: If a player is in Track 3 and has no badge, and there is a badge (e.g., 3.544) in Track 4 under a player in Track 4, the Track 3 player gets the default 2.50. You must never assign a badge from an adjacent column.
   - Default: If no valid blue DUPR rating badge exists directly below the player's name in their track (e.g., players with a "Reserved" avatar or unrated players), assign a default rating of 2.50.

=========================================
LOOP STEP 3: SELF-VERIFICATION LOOP
=========================================
Before outputting, loop through your transcribed players list and verify:
1. Did you skip any player profile visible in the grid that has a name (including those with "Reserved" yellow lock avatars)?
2. Did you duplicate any player?
3. For every player assigned a non-2.50 DUPR rating, is that rating badge vertically aligned with their name in the screenshot?

Respond ONLY with a JSON object in this format:
{
  "chain_of_thought": "Write your detailed step-by-step transcription and alignment verification logic for each row/column...",
  "players": [
    {
      "name": "Player Name",
      "dupr": 3.754
    }
  ]
}`;

  const content = [
    {
      type: "text",
      text: promptText
    },
    ...base64Images.map(b64 => ({
      type: "image_url",
      image_url: {
        url: `data:image/jpeg;base64,${b64}`
      }
    }))
  ];

  console.log(`[AI Auto-Fill] Calling /api/extract with provider: ${savedProvider}`);
  console.log(`[AI Auto-Fill] Active prompt sent to API:\n`, promptText);

  const response = await fetch("/api/extract", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": savedKey,
      "X-AI-Provider": savedProvider
    },
    body: JSON.stringify({
      model: savedProvider === 'openai' ? 'gpt-4o' : 'gemini-3.5-flash',
      messages: [
        {
          role: "user",
          content: content
        }
      ],
      max_tokens: 4000
    })
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`API error: ${response.statusCode || response.status} - ${errorText}`);
  }

  const resultData = await response.json();
  let parsed;
  try {
    const rawContent = resultData.choices[0].message.content;
    const cleanedContent = rawContent.replace(/```json/g, '').replace(/```/g, '').trim();
    parsed = JSON.parse(cleanedContent);
  } catch (parseErr) {
    console.error("Failed to parse AI response content:", resultData.choices[0].message.content, parseErr);
    throw new Error("AI returned an invalid response. Please try again.");
  }
  
  const rawPlayers = parsed.players || [];

  const filteredPlayers = rawPlayers.filter(player => {
    if (!player.name) return false;
    const nameTrimmed = player.name.trim().replace(/\s+/g, ' ');
    if (!nameTrimmed) return false;
    
    const nameLower = nameTrimmed.toLowerCase();
    
    if (
      nameLower === 'unknown' ||
      nameLower === 'unknown player' ||
      nameLower === 'placeholder' ||
      nameLower === 'n/a' ||
      nameLower === 'na' ||
      nameLower === 'null' ||
      nameLower === 'none' ||
      nameLower.includes('add player') ||
      nameLower.includes('invite') ||
      nameLower === '+' ||
      nameLower === 'empty'
    ) {
      return false;
    }
    
    return true;
  }).map(player => {
    let finalDupr = 2.50;
    if (typeof player.dupr === 'number' && !isNaN(player.dupr)) {
      finalDupr = player.dupr;
    } else if (typeof player.dupr === 'string') {
      const parsedFloat = parseFloat(player.dupr);
      if (!isNaN(parsedFloat)) {
        finalDupr = parsedFloat;
      }
    }

    return {
      name: player.name.trim().replace(/\s+/g, ' '),
      dupr: finalDupr,
      avatar: ''
    };
  });

  return filteredPlayers;
}

function escapeHtmlText(str) {
  return String(str == null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDuprValue(duprVal) {
  const num = Number(duprVal);
  const safe = Number.isFinite(num) && num > 0 ? num : 2.5;
  let formatted = safe.toString();
  const dotIdx = formatted.indexOf('.');
  if (dotIdx === -1) {
    formatted = safe.toFixed(2);
  } else if (formatted.length - dotIdx - 1 < 2) {
    formatted = safe.toFixed(2);
  }
  return formatted;
}

function extractReclubCodeClient(rawText) {
  if (typeof rawText !== 'string') return null;
  const trimmed = rawText.trim();
  if (!trimmed) return null;
  const urlMatch = trimmed.match(/(?:https?:\/\/)?(?:[a-z0-9-]+\.)*reclub\.co\/(?:[a-z]{2}(?:-[A-Z]{2})?\/)?m\/([A-Za-z0-9_-]{4,24})/i);
  if (urlMatch && urlMatch[1]) return urlMatch[1].trim();
  if (/^[A-Za-z0-9_-]{4,24}$/.test(trimmed)) return trimmed;
  return null;
}

function hasExistingBoardPlayers() {
  const activeCourts = appState.courts ? appState.courts.filter(c => c.isActive) : [];
  for (const court of activeCourts) {
    const entry = appState.entryState && appState.entryState[court.courtNumber];
    if (entry && Array.isArray(entry.names) && entry.names.some(n => n && n.trim() !== '')) {
      return true;
    }
  }
  const bench = appState.entryState && appState.entryState.bench;
  if (bench && Array.isArray(bench.names) && bench.names.some(n => n && n.trim() !== '')) {
    return true;
  }
  return false;
}

function applyImportedPlayerMetadata(players, { replace = false, reclubMeet = null } = {}) {
  if (replace) {
    appState.avatars = {};
    appState.playerProfiles = {};
  } else {
    if (!appState.avatars) appState.avatars = {};
    if (!appState.playerProfiles) appState.playerProfiles = {};
  }

  players.forEach((player) => {
    const key = normalizePlayerKey(player.name);
    if (!key) return;
    const avatarUrl = sanitizeAvatarUrl(player.avatarUrl || player.avatar || '');
    if (avatarUrl) {
      appState.avatars[key] = avatarUrl;
    }
    if (player.reclubUserId != null || player.reclubUsername) {
      appState.playerProfiles[key] = {
        reclubUserId: player.reclubUserId != null ? Number(player.reclubUserId) : null,
        reclubUsername: player.reclubUsername || '',
        avatarUrl: avatarUrl || ''
      };
    }
  });

  if (reclubMeet) {
    appState.reclubMeet = {
      code: reclubMeet.code || '',
      name: reclubMeet.name || '',
      url: reclubMeet.url || ''
    };
  } else if (replace) {
    appState.reclubMeet = null;
  }
}

async function upsertReclubPlayersDirectory(players) {
  const withId = (players || []).filter(p => p && p.reclubUserId != null);
  if (withId.length === 0) return;

  const now = Date.now();
  try {
    await Promise.all(
      withId.map((p) => {
        const playerRef = doc(db, "reclub_players", String(p.reclubUserId));
        const effectiveSource = p.edited ? 'manual' : (p.duprSource || 'default');
        const safeAvatar = sanitizeAvatarUrl(p.avatarUrl || p.avatar || '');
        const payload = {
          reclubUserId: Number(p.reclubUserId),
          name: getCleanPlayerName(p.name),
          username: p.reclubUsername || '',
          lastSeenAt: now
        };
        if (safeAvatar) {
          payload.avatarUrl = safeAvatar;
        }
        // Only write latestDupr/duprSource for verified Reclub or manual edits;
        // omitting them on 'error'/'default' preserves any existing valid DUPR via { merge: true }
        if ((effectiveSource === 'reclub' || effectiveSource === 'manual') && Number.isFinite(Number(p.dupr)) && Number(p.dupr) > 0) {
          payload.latestDupr = Number(p.dupr);
          payload.duprSource = effectiveSource;
        }
        return setDoc(playerRef, payload, { merge: true });
      })
    );
  } catch (err) {
    // Fail-safe: do not block drafting if Firestore rules haven't whitelisted reclub_players yet
    console.warn("Could not upsert reclub_players directory (non-blocking):", err?.message || err);
  }
}

function assignBalancedPlayersToCourts(extractedPlayers, options = {}) {
  const playersCopy = extractedPlayers.map(p => ({ ...p }));
  // Sort descending by dupr
  playersCopy.sort((a, b) => b.dupr - a.dupr);

  // Get active courts
  const activeCourts = appState.courts ? appState.courts.filter(c => c.isActive) : [];
  if (activeCourts.length === 0) return { draftedCount: 0, benchCount: 0 };

  // When drafting a full replacement while Stage 2 is active, cleanly reset back to Stage 1
  // and clear stale active matches/players so old Stage 1/2 state never mixes with the new roster.
  if (options.replaceMetadata !== false && appState.currentStage === 2) {
    resetToFreshStage1State({ clearActiveCourts: true });
  }

  const numCourts = activeCourts.length;
  const maxCourtCapacity = numCourts * 8;
  const draftedPlayers = playersCopy.slice(0, maxCourtCapacity);
  const overflowPlayers = playersCopy.slice(maxCourtCapacity);

  // Calculate target sizes for each active court (capped at 8 per court)
  const baseSize = Math.floor(draftedPlayers.length / numCourts);
  const remainder = draftedPlayers.length % numCourts;
  const targetSizes = activeCourts.map((_, idx) => {
    return Math.min(8, baseSize + (idx < remainder ? 1 : 0));
  });

  // Initialize player list for each active court
  const courtPlayersList = Array.from({ length: numCourts }, () => []);

  // Snake draft distribution: C1 -> C2 -> C3 -> C3 -> C2 -> C1... with target size enforcement
  let goingForward = true;
  let courtIndex = 0;
  for (let i = 0; i < draftedPlayers.length; i++) {
    const player = draftedPlayers[i];

    // Find the next court index in the draft direction that is not full
    let selectedIndex = courtIndex;
    let found = false;
    for (let step = 0; step < numCourts; step++) {
      if (courtPlayersList[selectedIndex].length < targetSizes[selectedIndex]) {
        found = true;
        break;
      }
      if (goingForward) {
        if (selectedIndex === numCourts - 1) {
          selectedIndex = numCourts - 1;
        } else {
          selectedIndex++;
        }
      } else {
        if (selectedIndex === 0) {
          selectedIndex = 0;
        } else {
          selectedIndex--;
        }
      }
    }

    // Fallback search if not found in draft direction
    if (!found) {
      for (let idx = 0; idx < numCourts; idx++) {
        if (courtPlayersList[idx].length < targetSizes[idx]) {
          selectedIndex = idx;
          found = true;
          break;
        }
      }
    }

    const nameWithDupr = `${player.name} (${formatDuprValue(player.dupr)})`;
    courtPlayersList[selectedIndex].push(nameWithDupr);

    // Update starting point index for next iteration
    courtIndex = selectedIndex;

    // Move to next court in snake draft sequence
    if (goingForward) {
      if (courtIndex === numCourts - 1) {
        goingForward = false;
      } else {
        courtIndex++;
      }
    } else {
      if (courtIndex === 0) {
        goingForward = true;
      } else {
        courtIndex--;
      }
    }
  }

  // Persist avatars, Reclub profiles, and meet metadata
  applyImportedPlayerMetadata(playersCopy, {
    replace: options.replaceMetadata !== false,
    reclubMeet: options.reclubMeet || null
  });

  // Route any overflow past 8 per court onto the Reserves Bench instead of dropping them
  const benchNames = overflowPlayers.map(p => `${p.name} (${formatDuprValue(p.dupr)})`);
  appState.entryState.bench = {
    names: benchNames,
    count: benchNames.length
  };

  // Assign to court entryState and pad to at least 4
  activeCourts.forEach((court, idx) => {
    const names = courtPlayersList[idx];
    while (names.length < 4) {
      names.push('');
    }
    if (names.length > 8) {
      names.length = 8;
    }

    appState.entryState[court.courtNumber] = {
      names: names,
      count: names.length
    };
  });

  // Re-render entry screen to update averages and display
  renderPlayerEntry(activeCourts);
  saveStateToCloud();

  if (options.upsertDirectory) {
    upsertReclubPlayersDirectory(playersCopy);
  }

  return { draftedCount: draftedPlayers.length, benchCount: overflowPlayers.length };
}

function addNewReclubPlayersToBench(selectedPlayers, reclubMeet) {
  const activeCourts = appState.courts ? appState.courts.filter(c => c.isActive) : [];
  const existingNamesLower = new Set();
  const existingReclubIds = new Set();

  const registerExisting = (rawName) => {
    const clean = getCleanPlayerName(rawName || '');
    if (!clean) return;
    existingNamesLower.add(clean.toLowerCase());
    const prof = getPlayerProfile(clean);
    if (prof && prof.reclubUserId != null) {
      existingReclubIds.add(Number(prof.reclubUserId));
    }
  };

  activeCourts.forEach((court) => {
    const entry = appState.entryState && appState.entryState[court.courtNumber];
    if (entry && Array.isArray(entry.names)) {
      entry.names.forEach(registerExisting);
    }
  });
  if (appState.entryState?.bench?.names) {
    appState.entryState.bench.names.forEach(registerExisting);
  }

  const newPlayers = [];
  const safeMetadataPlayers = [];

  selectedPlayers.forEach((p) => {
    const hasMatchingId = p.reclubUserId != null && existingReclubIds.has(Number(p.reclubUserId));
    const clean = getCleanPlayerName(p.name || '');
    const hasMatchingName = Boolean(clean && existingNamesLower.has(clean.toLowerCase()));

    if (hasMatchingId) {
      // Same Reclub player already on board: safe to refresh avatar/profile
      safeMetadataPlayers.push(p);
    } else if (hasMatchingName) {
      // Name collision without matching Reclub ID: skip adding and avoid clobbering existing avatar
    } else {
      newPlayers.push(p);
      safeMetadataPlayers.push(p);
    }
  });

  // Only set reclubMeet if one isn't already recorded for the current session
  applyImportedPlayerMetadata(safeMetadataPlayers, {
    replace: false,
    reclubMeet: appState.reclubMeet ? null : reclubMeet
  });

  if (!appState.entryState.bench) {
    appState.entryState.bench = { names: [], count: 0 };
  }
  newPlayers.forEach((p) => {
    appState.entryState.bench.names.push(`${p.name} (${formatDuprValue(p.dupr)})`);
  });
  appState.entryState.bench.count = appState.entryState.bench.names.length;

  renderPlayerEntry(activeCourts);
  saveStateToCloud();
  upsertReclubPlayersDirectory(selectedPlayers);

  return { addedCount: newPlayers.length, skippedCount: selectedPlayers.length - newPlayers.length };
}

function setupMagicAutoFill() {
  const autofillBtn = document.getElementById('magic-autofill-btn');
  const aiModal = document.getElementById('ai-upload-modal');
  const closeBtn = document.getElementById('ai-modal-close-btn');
  const fileInput = document.getElementById('ai-image-upload');
  const uploadZone = document.getElementById('ai-upload-zone');
  const processingState = document.getElementById('ai-processing-state');
  const processingTitle = document.getElementById('ai-processing-title');
  const processingSubtitle = document.getElementById('ai-processing-subtitle');

  // Tabs & Reclub DOM elements
  const modeTabs = document.getElementById('import-mode-tabs');
  const tabReclub = document.getElementById('tab-reclub-mode');
  const tabScreenshot = document.getElementById('tab-screenshot-mode');
  const reclubInputZone = document.getElementById('reclub-input-zone');
  const reclubLinkInput = document.getElementById('reclub-link-input');
  const reclubDetectedPill = document.getElementById('reclub-detected-pill');
  const reclubDetectedText = document.getElementById('reclub-detected-text');
  const reclubPillIcon = document.getElementById('reclub-pill-icon');
  const reclubPasteBtn = document.getElementById('reclub-paste-btn');
  const reclubClearBtn = document.getElementById('reclub-clear-btn');
  const reclubErrorBanner = document.getElementById('reclub-error-banner');
  const reclubFetchBtn = document.getElementById('reclub-fetch-btn');

  // Reclub Review DOM elements
  const reclubReviewZone = document.getElementById('reclub-review-zone');
  const reviewMeetCode = document.getElementById('reclub-review-meet-code');
  const reviewMeetName = document.getElementById('reclub-review-meet-name');
  const reviewSelectedCount = document.getElementById('reclub-review-selected-count');
  const reviewDefaultHint = document.getElementById('reclub-review-default-hint');
  const courtFitHint = document.getElementById('reclub-court-fit-hint');
  const reviewExistingWarning = document.getElementById('reclub-existing-warning');
  const confirmedCountBadge = document.getElementById('reclub-confirmed-count-badge');
  const selectAllBtn = document.getElementById('reclub-select-all-btn');
  const confirmedListEl = document.getElementById('reclub-confirmed-list');
  const waitlistSection = document.getElementById('reclub-waitlist-section');
  const waitlistToggle = document.getElementById('reclub-waitlist-toggle');
  const waitlistChevron = document.getElementById('reclub-waitlist-chevron');
  const waitlistCountBadge = document.getElementById('reclub-waitlist-count-badge');
  const waitlistListEl = document.getElementById('reclub-waitlist-list');
  const reviewBackBtn = document.getElementById('reclub-review-back-btn');
  const addBenchBtn = document.getElementById('reclub-add-bench-btn');
  const confirmDraftBtn = document.getElementById('reclub-confirm-draft-btn');

  if (!autofillBtn || !aiModal) return;

  let activeMode = 'reclub';
  let currentReclubPayload = null;
  let reviewItems = [];
  let reclubFetchController = null;
  let isFetchingReclub = false;

  const abortActiveReclubFetch = () => {
    if (reclubFetchController) {
      reclubFetchController.abort();
      reclubFetchController = null;
    }
    isFetchingReclub = false;
  };

  const closeModal = () => {
    abortActiveReclubFetch();
    updateDetectedCodePill();
    document.body.classList.remove('modal-open');
    setTimeout(() => {
      aiModal.classList.add('view-hidden');
    }, 300);
  };

  const setError = (msg) => {
    if (!reclubErrorBanner) return;
    if (msg) {
      reclubErrorBanner.textContent = msg;
      reclubErrorBanner.classList.remove('view-hidden');
    } else {
      reclubErrorBanner.textContent = '';
      reclubErrorBanner.classList.add('view-hidden');
    }
  };

  const updateDetectedCodePill = () => {
    if (!reclubLinkInput || !reclubDetectedPill) return;
    const rawVal = reclubLinkInput.value || '';
    const code = extractReclubCodeClient(rawVal);
    if (reclubClearBtn) {
      reclubClearBtn.classList.toggle('view-hidden', rawVal.trim().length === 0);
    }
    if (reclubFetchBtn) {
      reclubFetchBtn.disabled = !code || isFetchingReclub;
    }
    if (code) {
      if (reclubDetectedText) reclubDetectedText.textContent = `Detected: ${code}`;
      if (reclubPillIcon) reclubPillIcon.textContent = 'check_circle';
      reclubDetectedPill.classList.add('is-valid');
    } else {
      if (reclubDetectedText) reclubDetectedText.textContent = 'Waiting for link';
      if (reclubPillIcon) reclubPillIcon.textContent = 'link';
      reclubDetectedPill.classList.remove('is-valid');
    }
  };

  const showStep = (step) => {
    // step: 'input' | 'processing' | 'review'
    if (modeTabs) modeTabs.style.display = step === 'input' ? 'grid' : 'none';
    if (reclubInputZone) reclubInputZone.style.display = step === 'input' && activeMode === 'reclub' ? 'flex' : 'none';
    if (uploadZone) uploadZone.style.display = step === 'input' && activeMode === 'screenshot' ? 'flex' : 'none';
    if (processingState) processingState.style.display = step === 'processing' ? 'flex' : 'none';
    if (reclubReviewZone) reclubReviewZone.style.display = step === 'review' ? 'flex' : 'none';
  };

  const setActiveMode = (mode) => {
    abortActiveReclubFetch();
    activeMode = mode === 'screenshot' ? 'screenshot' : 'reclub';
    if (tabReclub) tabReclub.classList.toggle('active', activeMode === 'reclub');
    if (tabScreenshot) tabScreenshot.classList.toggle('active', activeMode === 'screenshot');
    setError('');
    updateDetectedCodePill();
    showStep('input');
  };

  const updateReviewSummary = () => {
    const selected = reviewItems.filter(item => item.selected);
    const defaultCount = selected.filter(item => (item.duprSource === 'default' || item.duprSource === 'error') && !item.edited).length;
    const errorCount = selected.filter(item => item.duprSource === 'error' && !item.edited).length;

    if (reviewSelectedCount) {
      reviewSelectedCount.textContent = `${selected.length} selected`;
    }
    if (reviewDefaultHint) {
      if (errorCount > 0 && defaultCount > errorCount) {
        reviewDefaultHint.textContent = `${defaultCount} at 2.50 (${errorCount} lookup failed)`;
      } else if (errorCount > 0) {
        reviewDefaultHint.textContent = `${errorCount} lookup failed (2.50)`;
      } else if (defaultCount > 0) {
        reviewDefaultHint.textContent = `${defaultCount} at 2.50 default`;
      } else {
        reviewDefaultHint.textContent = '';
      }
    }
    if (courtFitHint) {
      const activeCourts = appState.courts ? appState.courts.filter(c => c.isActive) : [];
      const numCourts = activeCourts.length;
      const count = selected.length;
      if (numCourts === 0) {
        courtFitHint.textContent = 'No active courts selected — activate at least 1 court first.';
        courtFitHint.classList.add('is-warning');
      } else if (count === 0) {
        courtFitHint.textContent = `${numCourts} active court${numCourts === 1 ? '' : 's'} ready (min ${numCourts * 4}, max ${numCourts * 8} players)`;
        courtFitHint.classList.remove('is-warning');
      } else {
        const minCap = numCourts * 4;
        const maxCap = numCourts * 8;
        const drafted = Math.min(count, maxCap);
        const overflow = Math.max(0, count - maxCap);
        const base = Math.floor(drafted / numCourts);
        const rem = drafted % numCourts;
        const sizes = Array.from({ length: numCourts }, (_, i) => base + (i < rem ? 1 : 0));
        const distStr = sizes.join(', ');

        if (count < minCap) {
          courtFitHint.textContent = `${count} selected -> needs at least ${minCap} players for ${numCourts} court${numCourts === 1 ? '' : 's'} (min 4/court)`;
          courtFitHint.classList.add('is-warning');
        } else if (overflow > 0) {
          courtFitHint.textContent = `${count} selected -> ${drafted} on ${numCourts} court${numCourts === 1 ? '' : 's'} (${distStr}), ${overflow} on Reserves Bench`;
          courtFitHint.classList.add('is-warning');
        } else {
          courtFitHint.textContent = `${count} selected -> ${numCourts} court${numCourts === 1 ? '' : 's'} (${distStr})`;
          courtFitHint.classList.remove('is-warning');
        }
      }
    }
    if (confirmDraftBtn) {
      confirmDraftBtn.disabled = selected.length === 0;
      confirmDraftBtn.textContent = selected.length > 0
        ? `Snake-Draft ${selected.length} Player${selected.length === 1 ? '' : 's'}`
        : 'Select Players to Draft';
    }
    if (addBenchBtn) {
      addBenchBtn.disabled = selected.length === 0;
    }
    if (selectAllBtn) {
      const confirmedItems = reviewItems.filter(i => i.group === 'confirmed');
      const allConfirmedSelected = confirmedItems.length > 0 && confirmedItems.every(i => i.selected);
      selectAllBtn.textContent = allConfirmedSelected ? 'Clear all' : 'Select all';
      selectAllBtn.style.display = confirmedItems.length > 0 ? 'inline-block' : 'none';
    }
  };

  const buildReviewRow = (item) => {
    const row = document.createElement('div');
    const isDefault = (item.duprSource === 'default' || item.duprSource === 'error') && !item.edited;
    row.className = `reclub-player-row${item.selected ? '' : ' is-unchecked'}${isDefault ? ' is-default-dupr' : ''}`;

    const initials = getPlayerInitials(item.name);
    const grad = getAvatarGradient(item.name);
    const safeAvatarUrl = sanitizeAvatarUrl(item.avatarUrl);
    const avatarHtml = safeAvatarUrl
      ? `<img src="${escapeHtmlText(safeAvatarUrl)}" class="reclub-player-avatar${item.isHost ? ' is-host' : ''}" alt="${escapeHtmlText(item.name)}" data-player-name="${escapeHtmlText(item.name)}" loading="lazy" onerror="window.handleAvatarImgError(this)">`
      : `<div class="reclub-player-avatar-fallback" style="background: ${grad}">${escapeHtmlText(initials)}</div>`;

    const subParts = [];
    if (item.reclubUsername) subParts.push(`@${item.reclubUsername}`);
    if (item.reclubUserId != null) subParts.push(`ID: ${item.reclubUserId}`);
    if (item.group === 'waitlist' && item.statusLabel) subParts.push(item.statusLabel);
    const subText = subParts.join(' · ') || 'Guest';

    const tagLabel = item.duprSource === 'error' ? 'retry' : 'default';

    row.innerHTML = `
      <input type="checkbox" class="reclub-player-check" ${item.selected ? 'checked' : ''} aria-label="Select ${escapeHtmlText(item.name)}">
      ${avatarHtml}
      <div class="reclub-player-info">
        <div class="reclub-player-name-line">
          <span class="reclub-player-name">${escapeHtmlText(item.name)}</span>
          ${item.isHost ? '<span class="reclub-host-badge">HOST</span>' : ''}
        </div>
        <div class="reclub-player-sub">${escapeHtmlText(subText)}</div>
      </div>
      <div class="reclub-dupr-wrap">
        <input type="number" step="0.001" min="1" max="9" class="reclub-dupr-input${isDefault ? ' is-default' : ''}" value="${formatDuprValue(item.dupr)}" aria-label="DUPR for ${escapeHtmlText(item.name)}">
        ${isDefault ? `<span class="reclub-default-tag">${tagLabel}</span>` : ''}
      </div>
    `;

    const checkbox = row.querySelector('.reclub-player-check');
    const duprInput = row.querySelector('.reclub-dupr-input');
    const defaultTag = row.querySelector('.reclub-default-tag');

    if (checkbox) {
      checkbox.addEventListener('change', () => {
        item.selected = checkbox.checked;
        row.classList.toggle('is-unchecked', !item.selected);
        updateReviewSummary();
      });
    }

    // Clicking anywhere on the row (outside the DUPR input) toggles selection
    row.addEventListener('click', (e) => {
      if (e.target.closest('.reclub-dupr-wrap') || e.target.closest('.reclub-dupr-input') || e.target === checkbox) {
        return;
      }
      if (checkbox) {
        checkbox.checked = !checkbox.checked;
        item.selected = checkbox.checked;
        row.classList.toggle('is-unchecked', !item.selected);
        updateReviewSummary();
      }
    });

    if (duprInput) {
      duprInput.addEventListener('input', () => {
        const parsed = parseFloat(duprInput.value);
        if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 9) {
          item.dupr = parsed;
          item.edited = true;
          item.duprSource = 'manual';
          duprInput.classList.remove('is-default');
          row.classList.remove('is-default-dupr');
          if (defaultTag) defaultTag.remove();
          updateReviewSummary();
        }
      });
      duprInput.addEventListener('blur', () => {
        const parsed = parseFloat(duprInput.value);
        if (!Number.isFinite(parsed) || parsed < 1 || parsed > 9) {
          item.dupr = 2.5;
          duprInput.value = '2.50';
        }
      });
    }

    return row;
  };

  const renderReclubReview = (payload) => {
    currentReclubPayload = payload;
    const confirmed = Array.isArray(payload.confirmed) ? payload.confirmed : [];
    const waitlist = Array.isArray(payload.waitlist) ? payload.waitlist : [];

    reviewItems = [
      ...confirmed.map(p => ({ ...p, selected: true, edited: false })),
      ...waitlist.map(p => ({ ...p, selected: false, edited: false }))
    ];

    if (reviewMeetCode) reviewMeetCode.textContent = payload.meet?.code || 'RECLUB';
    if (reviewMeetName) reviewMeetName.textContent = payload.meet?.name || 'Reclub Meet';
    if (confirmedCountBadge) confirmedCountBadge.textContent = String(confirmed.length);

    if (confirmedListEl) {
      confirmedListEl.innerHTML = '';
      if (confirmed.length === 0) {
        confirmedListEl.innerHTML = '<div style="font-size: 12.5px; color: var(--text-secondary); padding: 10px 4px;">No confirmed players found in this meet.</div>';
      } else {
        reviewItems.filter(i => i.group === 'confirmed').forEach(item => {
          confirmedListEl.appendChild(buildReviewRow(item));
        });
      }
    }

    if (waitlistSection && waitlistListEl && waitlistCountBadge) {
      if (waitlist.length > 0) {
        waitlistSection.classList.remove('view-hidden');
        waitlistCountBadge.textContent = String(waitlist.length);
        waitlistListEl.innerHTML = '';
        waitlistListEl.classList.add('view-hidden');
        if (waitlistChevron) waitlistChevron.textContent = 'expand_more';
        reviewItems.filter(i => i.group === 'waitlist').forEach(item => {
          waitlistListEl.appendChild(buildReviewRow(item));
        });
      } else {
        waitlistSection.classList.add('view-hidden');
        waitlistListEl.innerHTML = '';
      }
    }

    const boardHasPlayers = hasExistingBoardPlayers();
    const hasScoredSession = appState.currentStage === 2 || hasCompletedMatchesInTournament();
    if (reviewExistingWarning) {
      const shouldShowWarning = boardHasPlayers || hasScoredSession;
      reviewExistingWarning.classList.toggle('view-hidden', !shouldShowWarning);
      const warningSpan = reviewExistingWarning.querySelector('span:not(.material-symbols-outlined)');
      if (warningSpan) {
        if (hasScoredSession) {
          warningSpan.innerHTML = 'An active Round 1/2 session has scored matches. <strong>Snake-Draft</strong> resets to a fresh Round 1 and clears previous scores, or use <strong>Add New to Bench</strong> to keep the current roster.';
        } else {
          warningSpan.innerHTML = 'Courts already have players. <strong>Snake-Draft</strong> replaces current court lists, or use <strong>Add New to Bench</strong> to keep existing players.';
        }
      }
    }
    if (addBenchBtn) addBenchBtn.classList.toggle('view-hidden', !boardHasPlayers);

    updateReviewSummary();
    showStep('review');
  };

  autofillBtn.addEventListener('click', () => {
    aiModal.classList.remove('view-hidden');
    setTimeout(() => {
      document.body.classList.add('modal-open');
    }, 10);
    if (fileInput) fileInput.value = '';
    setError('');
    setActiveMode('reclub');
    updateDetectedCodePill();
    if (reclubLinkInput) {
      setTimeout(() => reclubLinkInput.focus(), 60);
    }
  });

  if (closeBtn) {
    closeBtn.addEventListener('click', closeModal);
  }

  aiModal.addEventListener('click', (e) => {
    if (e.target === aiModal) {
      closeModal();
    }
  });

  if (tabReclub) {
    tabReclub.addEventListener('click', () => setActiveMode('reclub'));
  }

  if (tabScreenshot) {
    tabScreenshot.addEventListener('click', () => setActiveMode('screenshot'));
  }

  if (reclubLinkInput) {
    reclubLinkInput.addEventListener('input', () => {
      setError('');
      updateDetectedCodePill();
    });
    reclubLinkInput.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        if (reclubFetchBtn && !reclubFetchBtn.disabled) {
          reclubFetchBtn.click();
        }
      }
    });
  }

  if (reclubPasteBtn && reclubLinkInput) {
    reclubPasteBtn.addEventListener('click', async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (text) {
          reclubLinkInput.value = text;
          setError('');
          updateDetectedCodePill();
          reclubLinkInput.focus();
        }
      } catch (err) {
        reclubLinkInput.focus();
        setError('Clipboard access was blocked by the browser. Paste directly into the box (Cmd/Ctrl+V).');
      }
    });
  }

  if (reclubClearBtn && reclubLinkInput) {
    reclubClearBtn.addEventListener('click', () => {
      reclubLinkInput.value = '';
      setError('');
      updateDetectedCodePill();
      reclubLinkInput.focus();
    });
  }

  if (selectAllBtn) {
    selectAllBtn.addEventListener('click', () => {
      const confirmedItems = reviewItems.filter(i => i.group === 'confirmed');
      if (confirmedItems.length === 0) return;
      const shouldSelect = !confirmedItems.every(i => i.selected);
      confirmedItems.forEach(i => { i.selected = shouldSelect; });
      if (confirmedListEl) {
        const rows = confirmedListEl.querySelectorAll('.reclub-player-row');
        rows.forEach((row) => {
          const cb = row.querySelector('.reclub-player-check');
          if (cb) cb.checked = shouldSelect;
          row.classList.toggle('is-unchecked', !shouldSelect);
        });
      }
      updateReviewSummary();
    });
  }

  if (waitlistToggle && waitlistListEl) {
    waitlistToggle.addEventListener('click', () => {
      const isHidden = waitlistListEl.classList.toggle('view-hidden');
      if (waitlistChevron) waitlistChevron.textContent = isHidden ? 'expand_more' : 'expand_less';
    });
  }

  if (reviewBackBtn) {
    reviewBackBtn.addEventListener('click', () => {
      showStep('input');
    });
  }

  if (reclubFetchBtn) {
    reclubFetchBtn.addEventListener('click', async () => {
      const rawText = reclubLinkInput ? reclubLinkInput.value.trim() : '';
      const code = extractReclubCodeClient(rawText);
      if (!code) {
        setError('Paste a valid Reclub meet link (e.g. https://reclub.co/m/GFEXXT) or the full invite text.');
        return;
      }

      abortActiveReclubFetch();
      const controller = new AbortController();
      reclubFetchController = controller;
      isFetchingReclub = true;
      updateDetectedCodePill();

      setError('');
      if (processingTitle) processingTitle.textContent = `Fetching Reclub Meet ${code}...`;
      if (processingSubtitle) processingSubtitle.textContent = 'Loading confirmed players, profile photos & Doubles DUPR';
      showStep('processing');

      try {
        const res = await fetch('/api/reclub', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ input: rawText }),
          signal: controller.signal
        });
        const data = await res.json().catch(() => ({}));
        if (reclubFetchController !== controller || aiModal.classList.contains('view-hidden')) {
          return;
        }
        if (!res.ok) {
          throw new Error(data.error || `Reclub import failed (HTTP ${res.status})`);
        }
        renderReclubReview(data);
      } catch (err) {
        if (err && err.name === 'AbortError') {
          return;
        }
        console.error('Reclub import error:', err);
        showStep('input');
        setError(err.message || 'Could not fetch players from Reclub.');
      } finally {
        if (reclubFetchController === controller) {
          reclubFetchController = null;
          isFetchingReclub = false;
          updateDetectedCodePill();
        }
      }
    });
  }

  if (confirmDraftBtn) {
    confirmDraftBtn.addEventListener('click', () => {
      const selected = reviewItems.filter(item => item.selected);
      if (selected.length === 0) return;

      const activeCourts = appState.courts ? appState.courts.filter(c => c.isActive) : [];
      if (activeCourts.length === 0) {
        showPremiumToast('Please activate at least one court before drafting players.');
        return;
      }

      const { draftedCount, benchCount } = assignBalancedPlayersToCourts(selected, {
        replaceMetadata: true,
        reclubMeet: currentReclubPayload?.meet || null,
        upsertDirectory: true
      });

      const toastMsg = benchCount > 0
        ? `Drafted ${draftedCount} players to courts and placed ${benchCount} on the Reserves Bench.`
        : `Successfully imported and snake-drafted ${draftedCount} players from Reclub!`;
      showPremiumToast(toastMsg);

      closeModal();
      setTimeout(() => {
        navigateTo('player-entry');
      }, 300);
    });
  }

  if (addBenchBtn) {
    addBenchBtn.addEventListener('click', () => {
      const selected = reviewItems.filter(item => item.selected);
      if (selected.length === 0) return;

      const { addedCount, skippedCount } = addNewReclubPlayersToBench(
        selected,
        currentReclubPayload?.meet || null
      );

      const toastMsg = addedCount > 0
        ? `Added ${addedCount} new player${addedCount === 1 ? '' : 's'} to Reserves Bench${skippedCount > 0 ? ` (${skippedCount} already on board)` : ''}.`
        : 'All selected players are already on the board (avatars & profiles refreshed).';
      showPremiumToast(toastMsg);

      closeModal();
      setTimeout(() => {
        navigateTo('player-entry');
      }, 300);
    });
  }

  if (fileInput) {
    fileInput.addEventListener('change', async (e) => {
      const files = e.target.files;
      if (!files || files.length === 0) return;

      if (processingTitle) processingTitle.textContent = 'Extracting Players & DUPR...';
      if (processingSubtitle) processingSubtitle.textContent = 'Analyzing uploaded screenshots';
      showStep('processing');

      try {
        const promises = Array.from(files).map(file => convertFileToBase64(file));
        const imageDataList = await Promise.all(promises);

        const extractedPlayers = await extractPlayersAndDUPRFromImages(imageDataList);

        if (extractedPlayers && extractedPlayers.length > 0) {
          const { draftedCount, benchCount } = assignBalancedPlayersToCourts(extractedPlayers, {
            replaceMetadata: true,
            reclubMeet: null,
            upsertDirectory: false
          });
          const toastMsg = benchCount > 0
            ? `Extracted ${draftedCount} players to courts and placed ${benchCount} on the Reserves Bench.`
            : `Successfully extracted and snake-drafted ${draftedCount} players!`;
          showPremiumToast(toastMsg);
          closeModal();
          setTimeout(() => {
            navigateTo('player-entry');
          }, 300);
        } else {
          showStep('input');
          showPremiumToast("No players could be extracted from the uploaded images. Try clearer screenshots.");
        }
      } catch (error) {
        console.error("AI Auto-Fill error:", error);
        showStep('input');
        showPremiumToast(`AI extraction error: ${error.message}`);
      }
    });
  }
}
