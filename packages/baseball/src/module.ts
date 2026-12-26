import type { SportModule } from "@dp/core";
import { initialAtBat, transition, type AtBatEvent, type AtBatState } from "./at-bat-machine";
import { OUTCOMES, OUTCOME_LABELS, settleResultCode, type Outcome } from "./outcomes";

/**
 * Baseball as the first sport module. It wraps the same functions the worker already runs, so passing
 * `checkSportModule` proves the shared contract fits a real, shipped sport, not only a sketch.
 */
export const baseballModule: SportModule<Outcome, AtBatState, AtBatEvent> = {
  sport: { id: "mlb", marketName: "Next At-Bat", outcomes: OUTCOMES },
  outcomeLabels: OUTCOME_LABELS,
  initialMarket: () => initialAtBat(),
  transition,
  settleResultCode,
  samples: {
    open: { type: "OPEN", batterId: "batter-1" },
    lock: (providerTs) => ({ type: "FIRST_PITCH", providerTs }),
    result: (resultCode, providerTs) => ({ type: "RESULT", resultCode, providerTs }),
    cancel: { type: "CANCEL", reason: "game_suspended" },
    codes: {
      outcome: { STRIKEOUT: "strikeout", WALK: "walk", IN_PLAY_OUT: "field_out", HIT: "single", HOME_RUN: "home_run" },
      void: "catcher_interf",
    },
  },
};
