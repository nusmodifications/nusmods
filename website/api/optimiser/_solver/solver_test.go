package solver

import (
	"encoding/json"
	"testing"

	constants "github.com/nusmodifications/nusmods/website/api/optimiser/_constants"
	models "github.com/nusmodifications/nusmods/website/api/optimiser/_models"
)

// scoringSlot builds a physical slot on dayIndex from startHour to endHour, with no venue
// coordinates (distance is not part of these scoring tests).
func scoringSlot(lessonKey string, dayIndex, startHour, endHour int) models.ModuleSlot {
	return models.ModuleSlot{
		LessonKey: lessonKey,
		DayIndex:  dayIndex,
		StartMin:  startHour * 60,
		EndMin:    endHour * 60,
	}
}

func scoringState(slots ...models.ModuleSlot) models.TimetableState {
	var state models.TimetableState
	for _, slot := range slots {
		state.DaySlots[slot.DayIndex] = insertSlotSorted(state.DaySlots[slot.DayIndex], slot)
	}
	return state
}

func scoringRequest(lunchStartHour, lunchEndHour int) models.OptimiserRequest {
	return models.OptimiserRequest{
		LunchStartMin:       lunchStartHour * 60,
		LunchEndMin:         lunchEndHour * 60,
		MaxConsecutiveHours: 4,
	}
}

func TestScoreIgnoresDaysWithOnlyRecordedLessons(t *testing.T) {
	recordings := map[string]struct{}{"REC1000|Lecture": {}}
	req := scoringRequest(12, 14)

	withoutRecordedDay := scoringState(scoringSlot("PHY1000|Lecture", 0, 9, 11))
	withRecordedDay := scoringState(
		scoringSlot("PHY1000|Lecture", 0, 9, 11),
		scoringSlot("REC1000|Lecture", 2, 9, 11),
	)

	got := scoreTimetableState(withRecordedDay, recordings, req)
	want := scoreTimetableState(withoutRecordedDay, recordings, req)
	if got != want {
		t.Errorf("score with a recorded-only day = %v, want %v (same as without that day)", got, want)
	}
}

func TestScoreDoesNotRewardSpreadingLessonsOverMoreDays(t *testing.T) {
	req := scoringRequest(12, 14)

	// Same four 2h lessons, every day has lunch and no gap is over the threshold
	packed := scoringState(
		scoringSlot("A|L", 0, 9, 11),
		scoringSlot("B|L", 0, 13, 15),
		scoringSlot("C|L", 1, 9, 11),
		scoringSlot("D|L", 1, 13, 15),
	)
	spread := scoringState(
		scoringSlot("A|L", 0, 9, 11),
		scoringSlot("B|L", 1, 9, 11),
		scoringSlot("C|L", 2, 9, 11),
		scoringSlot("D|L", 3, 9, 11),
	)

	packedScore := scoreTimetableState(packed, nil, req)
	spreadScore := scoreTimetableState(spread, nil, req)
	if spreadScore < packedScore {
		t.Errorf("spread over 4 days scored %v, better than packed into 2 days (%v)", spreadScore, packedScore)
	}
}

func TestScoreGapPenaltyExcludesLunchBreak(t *testing.T) {
	tests := []struct {
		name  string
		req   models.OptimiserRequest
		slots []models.ModuleSlot
		want  float64
	}{
		{
			// 3h gap 11-14, 1h of it is lunch: 2h idle, within the threshold
			name:  "3h gap over lunch has no gap penalty",
			req:   scoringRequest(12, 14),
			slots: []models.ModuleSlot{scoringSlot("A|L", 0, 9, 11), scoringSlot("B|L", 0, 14, 16)},
			want:  0,
		},
		{
			// 4h gap 10-14, 1h of it is lunch: 3h idle, 1h over the threshold
			name:  "4h gap over lunch is penalised as 3h idle",
			req:   scoringRequest(12, 14),
			slots: []models.ModuleSlot{scoringSlot("A|L", 0, 9, 10), scoringSlot("B|L", 0, 14, 15)},
			want:  constants.GapPenaltyRate,
		},
		{
			// Lunch fits in the 12-14 gap; the 3h gap 15-18 is outside the lunch window
			name: "gap outside the lunch window is not reduced",
			req:  scoringRequest(12, 14),
			slots: []models.ModuleSlot{
				scoringSlot("A|L", 0, 10, 12),
				scoringSlot("B|L", 0, 14, 15),
				scoringSlot("C|L", 0, 18, 19),
			},
			want: constants.GapPenaltyRate,
		},
		{
			// Both 3h gaps (9-12 and 13-16) fit a lunch in the 10-16 window, but a student
			// only eats lunch once, so only one of them is reduced
			name: "lunch break is taken off only one gap",
			req:  scoringRequest(10, 16),
			slots: []models.ModuleSlot{
				scoringSlot("A|L", 0, 8, 9),
				scoringSlot("B|L", 0, 12, 13),
				scoringSlot("C|L", 0, 16, 17),
			},
			want: constants.GapPenaltyRate,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got := scoreTimetableState(scoringState(tt.slots...), nil, tt.req)
			if got != tt.want {
				t.Errorf("score = %v, want %v", got, tt.want)
			}
		})
	}
}

func TestDayDistanceCountsWalkAcrossRecordedLesson(t *testing.T) {
	com := models.Coordinates{X: 103.7740, Y: 1.2949}
	utown := models.Coordinates{X: 103.7727, Y: 1.3050}
	recordings := map[string]struct{}{"REC1000|Lecture": {}}

	withSlotCoordinates := func(slot models.ModuleSlot, coordinates models.Coordinates) models.ModuleSlot {
		slot.Coordinates = coordinates
		return slot
	}
	first := withSlotCoordinates(scoringSlot("A|L", 0, 10, 11), com)
	recorded := withSlotCoordinates(scoringSlot("REC1000|Lecture", 0, 11, 13), com)
	last := withSlotCoordinates(scoringSlot("B|L", 0, 13, 14), utown)

	want := calculateDayDistanceScore([]models.ModuleSlot{first, last}, recordings)
	got := calculateDayDistanceScore([]models.ModuleSlot{first, recorded, last}, recordings)
	if want == 0 {
		t.Fatalf("walk from COM to UTown scored 0, test venues are too close")
	}
	if got != want {
		t.Errorf("distance with a recorded lesson between classes = %v, want %v", got, want)
	}
}

func TestBeamSearchAssignsSundayAtIndexSixAndReturnsSevenDays(t *testing.T) {
	const lessonKey = "SUNDAY1010|Lecture"
	sundaySlot := models.ModuleSlot{
		ClassNo:    "01",
		Day:        "Sunday",
		DayIndex:   6,
		StartMin:   9 * 60,
		EndMin:     10 * 60,
		StartTime:  "0900",
		EndTime:    "1000",
		LessonType: "Lecture",
		LessonKey:  lessonKey,
	}

	state := beamSearch(
		[]string{lessonKey},
		map[string][][]models.ModuleSlot{lessonKey: {{sundaySlot}}},
		1,
		1,
		map[string]struct{}{},
		models.OptimiserRequest{},
	)

	if state.Assignments[lessonKey] != "01" {
		t.Fatalf("Sunday assignment = %q, want %q", state.Assignments[lessonKey], "01")
	}
	if len(state.DaySlots[6]) != 1 || state.DaySlots[6][0].Day != "Sunday" {
		t.Fatalf("Sunday slots = %#v, want the selected Sunday class at index 6", state.DaySlots[6])
	}
	for dayIndex := 0; dayIndex < 6; dayIndex++ {
		if len(state.DaySlots[dayIndex]) != 0 {
			t.Errorf("DaySlots[%d] unexpectedly contains a class", dayIndex)
		}
	}

	encoded, err := json.Marshal(state)
	if err != nil {
		t.Fatalf("json.Marshal() error = %v", err)
	}
	var response struct {
		DaySlots    [][]json.RawMessage `json:"DaySlots"`
		DayDistance []float64           `json:"DayDistance"`
	}
	if err := json.Unmarshal(encoded, &response); err != nil {
		t.Fatalf("json.Unmarshal() error = %v", err)
	}
	if len(response.DaySlots) != 7 {
		t.Errorf("serialized DaySlots length = %d, want 7", len(response.DaySlots))
	}
	if len(response.DayDistance) != 7 {
		t.Errorf("serialized DayDistance length = %d, want 7", len(response.DayDistance))
	}
}
