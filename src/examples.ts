// The example projects. Each one is ordinary TwinCAT-style Structured Text;
// those with a machine come with a read-only I/O list the machine is wired to.

import { batteryScene } from './scenes/battery'
import { crossingScene } from './scenes/crossing'
import { motorScene } from './scenes/motor'
import { ROBOT_KINEMATICS, ROBOT_MAIN, ROBOT_MOVE, ROBOT_PALLET, ROBOT_TYPES } from './robot/program'
import { robotScene } from './scenes/robot'
import type { SceneDef } from './scenes/scene'
import { sorterScene } from './scenes/sorter'
import { tankScene } from './scenes/tank'

import type { ProjectFile } from './engine/loader'
export type { ProjectFile }
export interface Example {
  id: string
  title: string
  blurb: string
  scene?: SceneDef<any>
  files: ProjectFile[]
  /** Variables drawn in the scope when the example opens. */
  scope: string[]
}

export const SCENES: SceneDef<any>[] = [crossingScene, sorterScene, tankScene, motorScene, batteryScene, robotScene]
export const sceneById = (id: string | undefined) => SCENES.find(s => s.id === id)

const BLINKER = `PROGRAM MAIN
VAR
    fbClock  : TON;               // on-delay timer, used here as a clock
    tHalf    : TIME := T#500MS;   // half a blink period
    bLamp    : BOOL;              // switches over each time the clock fires
    nBlinks  : UINT;              // how many times the lamp came on
END_VAR

// The timer restarts itself: when its output Q comes on,
// the input IN drops for one cycle and the timing starts over.
fbClock(IN := NOT fbClock.Q, PT := tHalf);

IF fbClock.Q THEN
    bLamp := NOT bLamp;
    IF bLamp THEN
        nBlinks := nBlinks + 1;
    END_IF
END_IF

// Try it: change T#500MS to T#100MS while the program runs.
// The lamp speeds up at once and nBlinks keeps counting.
END_PROGRAM
`

const MOTOR = `PROGRAM MAIN
VAR
    bSafe    : BOOL;    // everything that must be TRUE before the motor may run
    fbClock  : TON;     // clock for the blinking fault lamp
    bBlink   : BOOL;
END_VAR

// Stop, emergency stop and overload are wired so that
// a broken wire reads the same as "stop".
bSafe := bStop AND bEStop AND NOT bOverload;

// Seal-in circuit: Start switches the motor on,
// and the motor's own state keeps it on after the button is released.
bMotor := (bStart OR bMotor) AND bSafe;

bLampRun := bMotor;

// Fault lamp: blinking while the overload relay is tripped,
// steady while the emergency stop is locked.
fbClock(IN := NOT fbClock.Q, PT := T#300MS);
IF fbClock.Q THEN
    bBlink := NOT bBlink;
END_IF
bLampFault := (bOverload AND bBlink) OR NOT bEStop;
END_PROGRAM
`

const CROSSING_TYPES = `TYPE E_Phase :
(
    CarsGreen,       // normal state: the cars drive
    CarsYellow,
    ClearForPeople,  // everyone has red while the last cars leave
    PeopleGreen,
    ClearForCars,    // everyone has red while the last pedestrians finish
    CarsRedYellow
);
END_TYPE
`

const CROSSING = `PROGRAM MAIN
VAR
    ePhase     : E_Phase := E_Phase.CarsGreen;
    ePhaseOld  : E_Phase := E_Phase.CarsGreen;
    fbTime     : TON;              // time spent in the current phase
    bRequest   : BOOL;             // somebody pressed the button
    tMinGreen  : TIME := T#6S;     // the cars get at least this long
    tWalk      : TIME := T#6S;     // green time for pedestrians
    tClear     : TIME := T#5S;     // time for the last pedestrian to reach the kerb
END_VAR

// Remember the request until the pedestrians have had their green.
IF bButton THEN
    bRequest := TRUE;
END_IF

// fbTime.ET counts up from the moment a phase starts.
fbTime(IN := TRUE, PT := T#1H);

CASE ePhase OF
    E_Phase.CarsGreen:
        IF bRequest AND fbTime.ET >= tMinGreen THEN
            ePhase := E_Phase.CarsYellow;
        END_IF

    E_Phase.CarsYellow:
        IF fbTime.ET >= T#2S THEN
            ePhase := E_Phase.ClearForPeople;
        END_IF

    E_Phase.ClearForPeople:
        IF fbTime.ET >= T#2S THEN
            ePhase := E_Phase.PeopleGreen;
        END_IF

    E_Phase.PeopleGreen:
        bRequest := FALSE;
        IF fbTime.ET >= tWalk THEN
            ePhase := E_Phase.ClearForCars;
        END_IF

    E_Phase.ClearForCars:
        IF fbTime.ET >= tClear THEN
            ePhase := E_Phase.CarsRedYellow;
        END_IF

    E_Phase.CarsRedYellow:
        IF fbTime.ET >= T#1S THEN
            ePhase := E_Phase.CarsGreen;
        END_IF
END_CASE

// A new phase restarts the timer.
IF ePhase <> ePhaseOld THEN
    fbTime(IN := FALSE);
    ePhaseOld := ePhase;
END_IF

// The lamps follow from the phase alone, so two greens can never happen.
bCarGreen  := ePhase = E_Phase.CarsGreen;
bCarYellow := ePhase = E_Phase.CarsYellow OR ePhase = E_Phase.CarsRedYellow;
bCarRed    := NOT bCarGreen AND ePhase <> E_Phase.CarsYellow;
bPedGreen  := ePhase = E_Phase.PeopleGreen;
bPedRed    := NOT bPedGreen;
bWaitLamp  := bRequest;
END_PROGRAM
`

const SORTER = `PROGRAM MAIN
VAR CONSTANT
    QUEUE_MAX : INT := 7;     // room for eight boxes between the two points
END_VAR
VAR
    fbArrived  : R_TRIG;      // a box reaches the measuring point
    fbPassed   : F_TRIG;      // ... and has left it again
    fbAtPusher : R_TRIG;      // a box reaches the pusher
    bSawLarge  : BOOL;        // the upper beam was broken while this box went by
    aQueue     : ARRAY[0..QUEUE_MAX] OF BOOL;   // boxes on their way: TRUE = large
    nIn        : INT;         // where the next measured box is written
    nOut       : INT;         // the box that reaches the pusher next
    fbPush     : TP;          // keeps the pusher out long enough
    nLarge     : UINT;
    nSmall     : UINT;
END_VAR

bConveyor := bRun;

// 1. Measure. A large box breaks both beams, a small one only the lower beam.
fbArrived(CLK := bSensorBox);
fbPassed(CLK := bSensorBox);
IF fbArrived.Q THEN
    bSawLarge := FALSE;
END_IF
IF bSensorBox AND bSensorLarge THEN
    bSawLarge := TRUE;
END_IF

// 2. When the box has passed, put the result at the end of the queue.
IF fbPassed.Q THEN
    aQueue[nIn] := bSawLarge;
    nIn := (nIn + 1) MOD (QUEUE_MAX + 1);
END_IF

// 3. The box at the pusher is the oldest one in the queue.
fbAtPusher(CLK := bSensorPusher);
fbPush(IN := fbAtPusher.Q AND aQueue[nOut], PT := T#450MS);
IF fbAtPusher.Q THEN
    IF aQueue[nOut] THEN
        nLarge := nLarge + 1;
    ELSE
        nSmall := nSmall + 1;
    END_IF
    nOut := (nOut + 1) MOD (QUEUE_MAX + 1);
END_IF

bPusher := fbPush.Q;
END_PROGRAM
`

const TANK_SCALE = `// Turns the raw counts of an analog input into a real-world value.
FUNCTION F_Scale : REAL
VAR_INPUT
    nRaw : INT;     // 0 .. 32767 from the terminal
    fMin : REAL;    // value at 0
    fMax : REAL;    // value at 32767
END_VAR
F_Scale := fMin + INT_TO_REAL(nRaw) * (fMax - fMin) / 32767.0;
END_FUNCTION
`

const TANK = `TYPE E_Step : (Idle, Filling, Heating, Draining, Done); END_TYPE

PROGRAM MAIN
VAR
    eStep     : E_Step;
    fLevel    : REAL;            // percent
    fTemp     : REAL;            // degrees C
    fbStart   : R_TRIG;
    fLevelSet : REAL := 80.0;
    fTempSet  : REAL := 60.0;
    nBatches  : UINT;
END_VAR

fLevel := F_Scale(nLevelRaw, 0.0, 100.0);
fTemp  := F_Scale(nTempRaw, 0.0, 100.0);
fbStart(CLK := bStart);

CASE eStep OF
    E_Step.Idle, E_Step.Done:
        IF fbStart.Q THEN
            eStep := E_Step.Filling;
        END_IF

    E_Step.Filling:
        IF fLevel >= fLevelSet OR bLevelMax THEN
            eStep := E_Step.Heating;
        END_IF

    E_Step.Heating:
        IF fTemp >= fTempSet THEN
            eStep := E_Step.Draining;
        END_IF

    E_Step.Draining:
        IF fLevel <= 0.5 THEN
            nBatches := nBatches + 1;
            eStep := E_Step.Done;
        END_IF
END_CASE

// Each output depends on the step alone.
bValveFill  := eStep = E_Step.Filling;
bHeater     := eStep = E_Step.Heating AND fLevel > 20.0;   // never heat an empty tank
bMixer      := eStep = E_Step.Heating;
bValveDrain := eStep = E_Step.Draining;
bLampDone   := eStep = E_Step.Done;
END_PROGRAM
`

const OOP_PUMP = `// Everything that can be switched on and reports a running time.
INTERFACE I_Device
METHOD Switch
VAR_INPUT
    bOn : BOOL;
END_VAR
END_METHOD
PROPERTY Hours : REAL
GET
END_GET
END_PROPERTY
END_INTERFACE

FUNCTION_BLOCK FB_Pump IMPLEMENTS I_Device
VAR_INPUT
    fFlowMax : REAL := 10.0;   // litres per second at full speed
END_VAR
VAR_OUTPUT
    bRunning : BOOL;
    fFlow    : REAL;           // litres per second right now
END_VAR
VAR
    _fSeconds : LREAL;         // total running time
END_VAR

// Body: called once per cycle. The flow ramps up and down.
IF bRunning THEN
    fFlow := MIN(fFlow + fFlowMax * 0.02, fFlowMax);
    _fSeconds := _fSeconds + 0.01;
ELSE
    fFlow := MAX(fFlow - fFlowMax * 0.05, 0.0);
END_IF

METHOD Switch
VAR_INPUT
    bOn : BOOL;
END_VAR
bRunning := bOn;
END_METHOD

PROPERTY Hours : REAL
GET
Hours := LREAL_TO_REAL(_fSeconds / 3600.0);
END_GET
END_PROPERTY
END_FUNCTION_BLOCK

// A pump that also counts how often it was started.
FUNCTION_BLOCK FB_CountingPump EXTENDS FB_Pump
VAR_OUTPUT
    nStarts : UINT;
END_VAR

SUPER^();

METHOD Switch
VAR_INPUT
    bOn : BOOL;
END_VAR
IF bOn AND NOT bRunning THEN
    nStarts := nStarts + 1;
END_IF
SUPER^.Switch(bOn);
END_METHOD
END_FUNCTION_BLOCK
`

const OOP_MAIN = `PROGRAM MAIN
VAR
    fbPump1   : FB_Pump;
    fbPump2   : FB_CountingPump := (fFlowMax := 25.0);
    aDevices  : ARRAY[1..2] OF I_Device;    // both pumps, seen through the interface
    fbClock   : TON;
    nDemand   : INT;                        // how many pumps are wanted: 0, 1 or 2
    fTotal    : REAL;                       // litres per second of the whole station
    i         : INT;
END_VAR

aDevices[1] := fbPump1;
aDevices[2] := fbPump2;

// Every three seconds the demand moves on: 0, 1, 2, 0, ...
fbClock(IN := NOT fbClock.Q, PT := T#3S);
IF fbClock.Q THEN
    nDemand := (nDemand + 1) MOD 3;
END_IF

// The loop only knows the interface. Which Switch runs depends on the pump.
FOR i := 1 TO 2 DO
    aDevices[i].Switch(bOn := i <= nDemand);
END_FOR

fbPump1();
fbPump2();
fTotal := fbPump1.fFlow + fbPump2.fFlow;
END_PROGRAM
`

const BUGS = `// Three classic mistakes. Press Run and read what the message says.
// Fix one and the next one shows up.

PROGRAM MAIN
VAR
    aSamples : ARRAY[1..8] OF INT := [12, 15, 11, 14, 13, 16, 12, 15];
    nSum     : INT;
    nCount   : INT;
    nAverage : INT;
    i        : BYTE;
    nRound   : UDINT;
END_VAR

nRound := nRound + 1;

// 1. The loop counter is a BYTE. What comes after 255?
nSum := 0;
FOR i := 0 TO 255 DO
    nSum := nSum + 1;
END_FOR

// 2. The array goes from 1 to 8. This loop does not.
nSum := 0;
FOR nCount := 0 TO 8 DO
    nSum := nSum + aSamples[nCount];
END_FOR

// 3. nCount is 0 here on purpose. A real PLC would stop with an exception.
nCount := 0;
nAverage := nSum / nCount;
END_PROGRAM
`

const TESTS_LIB = `// The code under test: a debounce filter and a small helper function.
FUNCTION_BLOCK FB_Debounce
VAR_INPUT
    bIn   : BOOL;
    tTime : TIME := T#50MS;    // bIn must stay TRUE this long
END_VAR
VAR_OUTPUT
    bOut  : BOOL;
END_VAR
VAR
    fbOn  : TON;
END_VAR

fbOn(IN := bIn, PT := tTime);
bOut := fbOn.Q;
END_FUNCTION_BLOCK

FUNCTION F_Clamp : INT
VAR_INPUT
    nValue : INT;
    nMin   : INT;
    nMax   : INT;
END_VAR
F_Clamp := LIMIT(nMin, nValue, nMax);
END_FUNCTION
`

const TESTS_SUITE = `// Unit tests in the style of TcUnit (tcunit.org).
// Each method is one test. The results appear under Messages.
FUNCTION_BLOCK FB_Tests EXTENDS TcUnit.FB_TestSuite
VAR
    fbDebounce : FB_Debounce;
    fbWait     : TON;
END_VAR

Clamp_KeepsValuesInRange();
Debounce_IgnoresShortPulses();

METHOD Clamp_KeepsValuesInRange
TEST('Clamp_KeepsValuesInRange');

AssertEquals_INT(Expected := 10, Actual := F_Clamp(15, 0, 10), Message := 'above the range');
AssertEquals_INT(Expected := 0,  Actual := F_Clamp(-3, 0, 10), Message := 'below the range');
AssertEquals_INT(Expected := 5,  Actual := F_Clamp(5, 0, 10),  Message := 'inside the range');

TEST_FINISHED();
END_METHOD

// This test needs several cycles: the debounce time has to pass.
METHOD Debounce_IgnoresShortPulses
TEST('Debounce_IgnoresShortPulses');

fbDebounce(bIn := TRUE);
fbWait(IN := TRUE, PT := T#40MS);

IF NOT fbWait.Q THEN
    AssertFalse(Condition := fbDebounce.bOut, Message := 'the output came on too early');
END_IF
IF fbDebounce.bOut THEN
    AssertTrue(Condition := fbWait.Q, Message := 'the output came on before 40 ms');
    TEST_FINISHED();
END_IF
END_METHOD
END_FUNCTION_BLOCK
`

const TESTS_MAIN = `PROGRAM MAIN
VAR
    fbTests : FB_Tests;
END_VAR

// Runs every test suite, once per cycle, until all tests have finished.
TcUnit.RUN();
END_PROGRAM
`

export const BATTERY_HMI = `// Everything the control room sees and sets.
VAR_GLOBAL
    // set by the operator
    fStartLevel       : REAL := 70.0;   // the duty pump starts above this level, %
    fStopLevel        : REAL := 30.0;   // the pumps stop below this level, %
    fHighLevel        : REAL := 85.0;   // the standby pump joins above this level, %
    bAuto             : BOOL := TRUE;   // automatic level control
    bManualA          : BOOL;           // run P-101A by hand (only when bAuto is FALSE)
    bManualB          : BOOL;           // run P-101B by hand (only when bAuto is FALSE)
    bReset            : BOOL;           // reset faults and the shutdown; the PLC clears it again

    // shown to the operator
    fLevel            : REAL;           // drum level, %
    fInflow           : REAL;           // from the wells, m3/h
    fOutflow          : REAL;           // to treatment, m3/h
    fPressure         : REAL;           // discharge pressure, bar
    fTotalOut         : LREAL;          // pumped since start, m3
    eDuty             : E_Duty;         // the pump that starts first
    bShutdown         : BOOL;           // high-high level: the inlet valve is closed

    // alarms
    bAlmLevelHigh     : BOOL;           // level above the high limit
    bAlmLevelHighHigh : BOOL;           // high-high level shutdown is active
    bAlmLevelLow      : BOOL;           // level below 10 %
    bAlmPumpAFault    : BOOL;           // P-101A tripped or did not start
    bAlmPumpBFault    : BOOL;           // P-101B tripped or did not start
END_VAR
`

const BATTERY_PUMP = `TYPE E_Duty : (PumpA, PumpB); END_TYPE

// One transfer pump: start command, fail-to-start supervision, statistics.
FUNCTION_BLOCK FB_Pump
VAR_INPUT
    bStartCmd : BOOL;     // the sequence wants this pump to run
    bRunning  : BOOL;     // run feedback from the starter
    bTripped  : BOOL;     // the motor protection has tripped
    bReset    : BOOL;     // clears a latched fault
    fDt       : LREAL;    // seconds per cycle
END_VAR
VAR_OUTPUT
    bStart    : BOOL;     // output to the starter
    bFault    : BOOL;     // latched: tripped, or no run feedback in time
    nStarts   : UDINT;
    fRunHours : LREAL;
END_VAR
VAR
    fbNoFeedback : TON;   // time allowed for the run feedback
    fbStarted    : R_TRIG;
END_VAR

IF bReset AND NOT bTripped THEN
    bFault := FALSE;
END_IF

bStart := bStartCmd AND NOT bFault;

fbNoFeedback(IN := bStart AND NOT bRunning, PT := T#3S);
IF bTripped OR fbNoFeedback.Q THEN
    bFault := TRUE;
    bStart := FALSE;
END_IF

fbStarted(CLK := bRunning);
IF fbStarted.Q THEN
    nStarts := nStarts + 1;
END_IF
IF bRunning THEN
    fRunHours := fRunHours + fDt / 3600.0;
END_IF
END_FUNCTION_BLOCK
`

const BATTERY_MAIN = `PROGRAM MAIN
VAR
    fbPumpA      : FB_Pump;
    fbPumpB      : FB_Pump;
    bDutyDemand  : BOOL;      // level control wants the duty pump
    bLagDemand   : BOOL;      // level control wants the standby pump as well
    fbPumpedDown : F_TRIG;
    bCmdA        : BOOL;
    bCmdB        : BOOL;
    fDt          : LREAL;     // seconds per cycle
END_VAR

fDt := UDINT_TO_LREAL(_TaskInfo[1].CycleTime) * 1.0E-7;

// 1. Scale the analog inputs to engineering units.
fLevel    := F_Scale(nLevelRaw, 0.0, 100.0);
fInflow   := F_Scale(nInflowRaw, 0.0, 200.0);
fOutflow  := F_Scale(nOutflowRaw, 0.0, 400.0);
fPressure := F_Scale(nPressureRaw, 0.0, 16.0);

// 2. Level control with hysteresis: start high, stop low.
IF fLevel >= fStartLevel THEN
    bDutyDemand := TRUE;
ELSIF fLevel <= fStopLevel THEN
    bDutyDemand := FALSE;
END_IF
IF fLevel >= fHighLevel THEN
    bLagDemand := TRUE;
ELSIF fLevel <= fStopLevel THEN
    bLagDemand := FALSE;
END_IF

// 3. High-high level closes the inlet. It stays closed until the level is
//    back below the high limit and the operator has reset it.
IF bLevelSwitchHH OR fLevel >= 95.0 THEN
    bShutdown := TRUE;
END_IF
IF bReset AND fLevel < fHighLevel AND NOT bLevelSwitchHH THEN
    bShutdown := FALSE;
END_IF
bInletValveOpen := NOT bShutdown;

// 4. Duty and standby swap after every pump-down, so both pumps wear evenly.
//    A faulted duty pump hands over at once.
fbPumpedDown(CLK := bDutyDemand);
IF fbPumpedDown.Q THEN
    IF eDuty = E_Duty.PumpA THEN
        eDuty := E_Duty.PumpB;
    ELSE
        eDuty := E_Duty.PumpA;
    END_IF
END_IF
IF eDuty = E_Duty.PumpA AND fbPumpA.bFault AND NOT fbPumpB.bFault THEN
    eDuty := E_Duty.PumpB;
ELSIF eDuty = E_Duty.PumpB AND fbPumpB.bFault AND NOT fbPumpA.bFault THEN
    eDuty := E_Duty.PumpA;
END_IF

// 5. Start commands.
IF bAuto THEN
    bCmdA := (bDutyDemand AND eDuty = E_Duty.PumpA) OR (bLagDemand AND eDuty = E_Duty.PumpB);
    bCmdB := (bDutyDemand AND eDuty = E_Duty.PumpB) OR (bLagDemand AND eDuty = E_Duty.PumpA);
ELSE
    bCmdA := bManualA;
    bCmdB := bManualB;
END_IF
IF fLevel < 5.0 THEN        // never run a pump dry
    bCmdA := FALSE;
    bCmdB := FALSE;
END_IF

fbPumpA(bStartCmd := bCmdA, bRunning := bPumpARunning, bTripped := bPumpATripped, bReset := bReset, fDt := fDt);
fbPumpB(bStartCmd := bCmdB, bRunning := bPumpBRunning, bTripped := bPumpBTripped, bReset := bReset, fDt := fDt);
bPumpAStart := fbPumpA.bStart;
bPumpBStart := fbPumpB.bStart;

// 6. Totals and alarms.
fTotalOut := fTotalOut + fOutflow * fDt / 3600.0;

bAlmLevelHigh     := fLevel >= fHighLevel;
bAlmLevelHighHigh := bShutdown;
bAlmLevelLow      := fLevel < 10.0;
bAlmPumpAFault    := fbPumpA.bFault;
bAlmPumpBFault    := fbPumpB.bFault;

bReset := FALSE;            // the reset button is a one-shot
END_PROGRAM
`

const AXIS = `// Motion without a drive: the Tc2_MC2 blocks on a simulated axis.
// The same code moves a real axis in TwinCAT.
// Watch the position and the velocity in the scope.
PROGRAM MAIN
VAR
    fbAxis    : AXIS_REF;           // the axis, simulated here
    fbPower   : MC_Power;
    fbMove    : MC_MoveAbsolute;
    fbPause   : TON;
    bEnable   : BOOL := TRUE;       // switch off: the move is refused
    fTarget   : LREAL := 250.0;     // mm
    fVelocity : LREAL := 400.0;     // mm/s
    nStep     : INT;
    nMoves    : DINT;
END_VAR

fbPower(Axis := fbAxis, Enable := bEnable,
        Enable_Positive := TRUE, Enable_Negative := TRUE);

// A rising edge of Execute starts the move.
// Done comes when the axis stands at the target.
fbMove(Axis := fbAxis, Execute := nStep = 10,
       Position := fTarget, Velocity := fVelocity,
       Acceleration := 1500.0, Deceleration := 1500.0);
fbPause(IN := nStep = 20, PT := T#600MS);

CASE nStep OF
    0:  // wait until the drive is ready
        IF fbPower.Status THEN
            nStep := 10;
        END_IF
    10: // moving
        IF fbMove.Done THEN
            nMoves := nMoves + 1;
            nStep := 20;
        ELSIF fbMove.Error OR fbMove.CommandAborted THEN
            nStep := 0;             // fbMove.ErrorID says why
        END_IF
    20: // a short rest, then back the other way
        IF fbPause.Q THEN
            IF fTarget > 0.0 THEN
                fTarget := 0.0;
            ELSE
                fTarget := 250.0;
            END_IF
            nStep := 10;
        END_IF
END_CASE

fbAxis.ReadStatus();                // refreshes fbAxis.Status
END_PROGRAM
`

const PID = `// A PID controller from Tc2_Utilities holds the level of a tank.
// Change fOutflow or fSetpoint in the watch list
// and see the level settle again.
PROGRAM MAIN
VAR
    fbPID     : FB_BasicPID;
    fSetpoint : LREAL := 60.0;      // % level wanted
    fLevel    : LREAL := 20.0;      // % level now
    fValve    : LREAL;              // % opening of the inlet valve
    fOutflow  : LREAL := 30.0;      // what the plant takes out
    fKp       : LREAL := 4.0;       // gain
    fTn       : LREAL := 6.0;       // integral time, s; 0 = no I part
    fCycle    : LREAL;              // seconds between two calls
END_VAR

fCycle := UDINT_TO_LREAL(_TaskInfo[GETCURTASKINDEXEX()].CycleTime) * 1.0E-7;

fbPID(fSetpointValue := fSetpoint, fActualValue := fLevel,
      fCtrlCycleTime := fCycle, fKp := fKp, fTn := fTn,
      fTv := 0.0, fTd := 0.0, bReset := FALSE);
fValve := LIMIT(0.0, fbPID.fCtrlOutput, 100.0);

// The tank: the valve fills it, the outflow empties it.
fLevel := LIMIT(0.0, fLevel + (fValve - fOutflow) * fCycle * 0.5, 100.0);
END_PROGRAM
`

const TELEMETRY = `// A reading goes out as JSON over MQTT once a second and comes back in.
// There is no network here: the broker is inside the simulated PLC, so
// what the program publishes it can also subscribe to. In TwinCAT the
// same code talks to a real broker.
PROGRAM MAIN
VAR
    fbMqtt    : FB_IotMqttClient;
    fbQueue   : FB_IotMqttMessageQueue;
    fbMessage : FB_IotMqttMessage;
    fbJson    : FB_JsonReadWriteDataType;
    fbParser  : FB_JsonDomParser;
    fbEvery   : TON := (PT := T#1S);
    sTopicPub : STRING := 'plant/TK-101/reading';
    sTopicSub : STRING := 'plant/+/reading';     // + stands for any one name
    stNow     : ST_Reading;          // what the plant is doing
    sOut      : STRING(255);         // the JSON that was sent
    sIn       : STRING(255);         // the JSON that came back
    fLevelIn  : LREAL;               // the level read out of it
    nSent     : UDINT;
    nReceived : UDINT;
    bSetUp    : BOOL;
    bSubscribed : BOOL;
    fStep     : LREAL := 0.0625;
END_VAR

// The plant: a level that goes up and down.
stNow.fLevel := stNow.fLevel + fStep;
IF stNow.fLevel > 80.0 OR stNow.fLevel < 20.0 THEN fStep := -fStep; END_IF
stNow.bFilling := fStep > 0.0;

IF NOT bSetUp THEN
    bSetUp := TRUE;
    stNow.sTag := 'TK-101';
    stNow.fLevel := 20.0;
    fbMqtt.sHostName := 'localhost';
    fbMqtt.nHostPort := 1883;
    fbMqtt.sClientId := 'firstscan-demo';
    fbMqtt.ipMessageQueue := fbQueue;
END_IF
fbMqtt.Execute(TRUE);

IF fbMqtt.bConnected THEN
    IF NOT bSubscribed THEN
        bSubscribed := fbMqtt.Subscribe(sTopic := sTopicSub, eQoS := TcIotMqttQos.AtMostOnceDelivery);
    END_IF
    fbEvery(IN := TRUE);
    IF fbEvery.Q THEN
        fbEvery(IN := FALSE);
        stNow.nCount := stNow.nCount + 1;
        // the structure as JSON, by its type
        fbJson.CopyJsonStringFromSymbol('ST_Reading', SIZEOF(stNow), ADR(stNow), sOut, SIZEOF(sOut));
        fbMqtt.Publish(sTopic := sTopicPub, pPayload := ADR(sOut), nPayloadSize := LEN2(ADR(sOut)) + 1,
                       eQoS := TcIotMqttQos.AtMostOnceDelivery, bRetain := FALSE, bQueue := FALSE);
        nSent := nSent + 1;
    END_IF
END_IF

// What arrives: take the level out of the JSON again.
IF fbQueue.nQueuedMessages > 0 THEN
    IF fbQueue.Dequeue(fbMessage := fbMessage) THEN
        fbMessage.GetPayload(pPayload := ADR(sIn), nPayloadSize := SIZEOF(sIn), bSetNullTermination := FALSE);
        fLevelIn := fbParser.GetDouble(fbParser.FindMember(fbParser.ParseDocument(sIn), 'fLevel'));
        nReceived := nReceived + 1;
    END_IF
END_IF
END_PROGRAM
`

const TELEMETRY_TYPES = `TYPE ST_Reading :
STRUCT
    sTag     : STRING(15);
    fLevel   : LREAL;      // %
    bFilling : BOOL;
    nCount   : UDINT;
END_STRUCT
END_TYPE
`

const BLANK = `PROGRAM MAIN
VAR
    nCycles : UDINT;
END_VAR

nCycles := nCycles + 1;
END_PROGRAM
`

export const EXAMPLES: Example[] = [
  {
    id: 'robot', title: 'Robot cell', blurb: 'Six axes in 3D: kinematics, a smooth path, a moving belt',
    scene: robotScene,
    files: [
      { name: 'MAIN', text: ROBOT_MAIN }, { name: 'FB_RobotKinematics', text: ROBOT_KINEMATICS }, { name: 'FB_ArchMove', text: ROBOT_MOVE },
      { name: 'F_PalletPose', text: ROBOT_PALLET }, { name: 'Types', text: ROBOT_TYPES },
    ],
    scope: ['GVL_IO.fJoint1', 'GVL_IO.fJoint2', 'GVL_IO.fJoint3', 'MAIN.fOverride', 'GVL_IO.bGripper'],
  },
  {
    id: 'crossing', title: 'Pedestrian crossing', blurb: 'A state machine with CASE and a timer',
    scene: crossingScene,
    files: [{ name: 'MAIN', text: CROSSING }, { name: 'E_Phase', text: CROSSING_TYPES }],
    scope: ['GVL_IO.bButton', 'GVL_IO.bCarGreen', 'GVL_IO.bCarYellow', 'GVL_IO.bPedGreen', 'MAIN.fbTime.ET'],
  },
  {
    id: 'sorter', title: 'Conveyor sorter', blurb: 'Edges, a queue in an array, a pulse timer',
    scene: sorterScene,
    files: [{ name: 'MAIN', text: SORTER }],
    scope: ['GVL_IO.bSensorBox', 'GVL_IO.bSensorLarge', 'GVL_IO.bSensorPusher', 'GVL_IO.bPusher'],
  },
  {
    id: 'tank', title: 'Batch tank', blurb: 'Analog scaling, a step sequence, a function',
    scene: tankScene,
    files: [{ name: 'MAIN', text: TANK }, { name: 'F_Scale', text: TANK_SCALE }],
    scope: ['MAIN.fLevel', 'MAIN.fTemp', 'GVL_IO.bValveFill', 'GVL_IO.bHeater', 'GVL_IO.bValveDrain'],
  },
  {
    id: 'battery', title: 'Pump station', blurb: 'Duty and standby pumps, a shutdown, alarms',
    scene: batteryScene,
    files: [{ name: 'MAIN', text: BATTERY_MAIN }, { name: 'FB_Pump', text: BATTERY_PUMP }, { name: 'F_Scale', text: TANK_SCALE }, { name: 'GVL_HMI', text: BATTERY_HMI }],
    scope: ['GVL_HMI.fLevel', 'GVL_HMI.fInflow', 'GVL_HMI.fOutflow', 'GVL_IO.bPumpAStart', 'GVL_IO.bPumpBStart'],
  },
  {
    id: 'motor', title: 'Motor starter', blurb: 'The seal-in circuit, in three lines',
    scene: motorScene,
    files: [{ name: 'MAIN', text: MOTOR }],
    scope: ['GVL_IO.bStart', 'GVL_IO.bStop', 'GVL_IO.bMotor', 'GVL_IO.bLampFault'],
  },
  {
    id: 'axis', title: 'Motion axis', blurb: 'MC_Power and MC_MoveAbsolute on a simulated axis',
    files: [{ name: 'MAIN', text: AXIS }],
    scope: ['MAIN.fbAxis.NcToPlc.ActPos', 'MAIN.fbAxis.NcToPlc.ActVelo', 'MAIN.fbMove.Busy', 'MAIN.fbMove.Done'],
  },
  {
    id: 'pid', title: 'PID control', blurb: 'FB_BasicPID holds a tank level',
    files: [{ name: 'MAIN', text: PID }],
    scope: ['MAIN.fSetpoint', 'MAIN.fLevel', 'MAIN.fValve'],
  },
  {
    id: 'telemetry', title: 'JSON over MQTT', blurb: 'A reading sent as JSON once a second, and read back',
    files: [{ name: 'MAIN', text: TELEMETRY }, { name: 'ST_Reading', text: TELEMETRY_TYPES }],
    scope: ['MAIN.stNow.fLevel', 'MAIN.fLevelIn', 'MAIN.nReceived'],
  },
  {
    id: 'blinker', title: 'Blinker', blurb: 'One TON timer, the shortest program here',
    files: [{ name: 'MAIN', text: BLINKER }],
    scope: ['MAIN.bLamp', 'MAIN.fbClock.Q', 'MAIN.fbClock.ET'],
  },
  {
    id: 'pumps', title: 'Function blocks and interfaces', blurb: 'Methods, properties, EXTENDS, an interface',
    files: [{ name: 'MAIN', text: OOP_MAIN }, { name: 'Pumps', text: OOP_PUMP }],
    scope: ['MAIN.nDemand', 'MAIN.fbPump1.fFlow', 'MAIN.fbPump2.fFlow', 'MAIN.fTotal'],
  },
  {
    id: 'tests', title: 'Unit tests', blurb: 'TcUnit-style tests that run in a second',
    files: [{ name: 'FB_Tests', text: TESTS_SUITE }, { name: 'Lib', text: TESTS_LIB }, { name: 'MAIN', text: TESTS_MAIN }],
    scope: [],
  },
  {
    id: 'bugs', title: 'Three classic bugs', blurb: 'See how faults are explained',
    files: [{ name: 'MAIN', text: BUGS }],
    scope: [],
  },
  {
    id: 'blank', title: 'Empty project', blurb: 'Start from nothing',
    files: [{ name: 'MAIN', text: BLANK }],
    scope: ['MAIN.nCycles'],
  },
]

export const exampleById = (id: string) => EXAMPLES.find(e => e.id === id)

/** All files of an example, including the I/O list of its machine. */
export function exampleFiles(ex: Example): ProjectFile[] {
  const files = ex.files.map(f => ({ ...f }))
  if (ex.scene) files.push({ name: ex.scene.ioName, text: ex.scene.ioFile, readOnly: true })
  return files
}
