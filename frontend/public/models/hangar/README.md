# Hangar models

Three airplanes (trainer, airliner, supersonic) and three cutaway engines (propeller, turbofan, afterburner).
Original VortexGen models, built from code. No outside licence, no credit needed, no maker or airline names or logos.

- Nose +X, up +Y, right wing +Z, real metres.
- Every part has `userData.label` (plain words) and `userData.zone`. Engine parts also have `userData.step` (`suck`, `squeeze`, `bang`, `blow`).
- Airplane clips: `roll_right`, `roll_left`, `nose_up`, `nose_down`, `turn_nose_right`, `turn_nose_left`, plus `flaps`, `spoilers`, `gear_up`, `nose_droop`, `fans` and `propeller` where they apply. The clips already move each panel the correct way.
- Engine clips: `run` (loop), `apart`, and `afterburner` on the afterburner engine.

Texts, pairs and unlock chapters are in `src/data/hangarModels.js`.
