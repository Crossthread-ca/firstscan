// The Structured Text of the robot cell. The robot has no controller of its own here: the PLC
// computes the six joint angles, 100 times a second.

export const ROBOT_IO = `// Inputs and outputs of the robot cell.
VAR_GLOBAL
    // operator
    bStart        AT %I* : BOOL;    // green button
    bStop         AT %I* : BOOL;    // red button, wired so that FALSE means "stop"
    bCurtainClear AT %I* : BOOL;    // light curtain: FALSE when somebody steps through

    // belt and camera
    nEncoder      AT %I* : UDINT;   // belt encoder: 10 counts per mm
    bCameraBox    AT %I* : BOOL;    // a box is right under the camera
    fCameraY      AT %I* : LREAL;   // how far it lies off the middle of the belt, mm
    fCameraAngle  AT %I* : LREAL;   // how far it is turned, degrees

    // robot and pallet
    bDrivesOk     AT %I* : BOOL;    // FALSE after a collision
    bVacuumOk     AT %I* : BOOL;    // the gripper holds something
    bPalletReady  AT %I* : BOOL;    // a pallet stands in its place

    bDrivesOn     AT %Q* : BOOL;    // releases the brakes: the joints follow the angles below
    fJoint1       AT %Q* : LREAL;   // degrees: turns the whole arm
    fJoint2       AT %Q* : LREAL;   // shoulder
    fJoint3       AT %Q* : LREAL;   // elbow
    fJoint4       AT %Q* : LREAL;   // rolls the forearm
    fJoint5       AT %Q* : LREAL;   // bends the wrist
    fJoint6       AT %Q* : LREAL;   // turns the gripper
    bGripper      AT %Q* : BOOL;    // vacuum on
    bBelt         AT %Q* : BOOL;    // belt motor
    bPalletAway   AT %Q* : BOOL;    // sends the full pallet away; an empty one comes back
    bLampGreen    AT %Q* : BOOL;    // stack light
    bLampYellow   AT %Q* : BOOL;
    bLampRed      AT %Q* : BOOL;
END_VAR
`

export const ROBOT_TYPES = `// Where the gripper is and which way it points.
// X goes to the right, Y away from you, Z up. The robot stands at 0, 0.
TYPE ST_Pose :
STRUCT
    fX     : LREAL;            // mm
    fY     : LREAL;            // mm
    fZ     : LREAL;            // mm above the floor
    fYaw   : LREAL;            // degrees, turned about the vertical
    fPitch : LREAL := 90.0;    // degrees below level: 90 points straight down
    fRoll  : LREAL;            // degrees, turned about its own axis
END_STRUCT
END_TYPE

// A box as the camera saw it.
TYPE ST_Box :
STRUCT
    nEncoder : UDINT;          // belt encoder at that moment
    fY       : LREAL;          // mm off the middle of the belt
    fAngle   : LREAL;          // degrees
END_STRUCT
END_TYPE

TYPE E_Step :
(
    Waiting,         // until a box is near enough
    GoToBox,
    Grip,
    GoToPallet,
    Release,
    GoToWait,
    ChangePallet
);
END_TYPE
`

export const ROBOT_KINEMATICS = `// Inverse kinematics: from a pose of the gripper to the six joint angles.
//
// The axes of joints 4, 5 and 6 meet in one point, the wrist. That splits the
// problem in two: joints 1 to 3 bring the wrist to its place, and joints 4 to 6
// then turn the gripper the right way.
FUNCTION_BLOCK FB_RobotKinematics
VAR_INPUT
    stPose     : ST_Pose;
END_VAR
VAR_OUTPUT
    aJoint     : ARRAY[1..6] OF LREAL;    // degrees; the last good ones if out of reach
    bReachable : BOOL;
END_VAR
VAR CONSTANT
    SHOULDER_Z : LREAL := 800.0;    // height of the shoulder, mm
    SHOULDER_X : LREAL := 200.0;    // how far it sits in front of joint 1
    UPPER_ARM  : LREAL := 900.0;    // shoulder to elbow
    FOREARM    : LREAL := 900.0;    // elbow to wrist
    TOOL       : LREAL := 340.0;    // wrist to suction cups
    DEG        : LREAL := 57.29577951308232;
END_VAR
VAR
    fSinA, fCosA, fSinB, fCosB, fSinC, fCosC : LREAL;
    fAxisX, fAxisY, fAxisZ : LREAL;       // the way the gripper points
    fWristX, fWristY, fWristZ : LREAL;
    fOut, fUp, fDist : LREAL;             // from the shoulder to the wrist
    q1, q2, q3, q23  : LREAL;             // radians
    fSin1, fCos1, fSin23, fCos23 : LREAL;
    fAlong, fSide, fDown : LREAL;         // the gripper's axis, seen from the forearm
    fN, fT           : LREAL;
    q6               : LREAL;
END_VAR

fSinA := SIN(stPose.fYaw / DEG);     fCosA := COS(stPose.fYaw / DEG);
fSinB := SIN(stPose.fPitch / DEG);   fCosB := COS(stPose.fPitch / DEG);
fSinC := SIN(stPose.fRoll / DEG);    fCosC := COS(stPose.fRoll / DEG);

// 1. From the suction cups back along the gripper to the wrist.
fAxisX := fCosA * fCosB;
fAxisY := fSinA * fCosB;
fAxisZ := -fSinB;
fWristX := stPose.fX - TOOL * fAxisX;
fWristY := stPose.fY - TOOL * fAxisY;
fWristZ := stPose.fZ - TOOL * fAxisZ;

// 2. Joint 1 turns the arm towards the wrist. What is left is a triangle:
//    upper arm, forearm, and the line from the shoulder to the wrist.
q1    := F_Atan2(fWristY, fWristX);
fOut  := SQRT(fWristX * fWristX + fWristY * fWristY) - SHOULDER_X;
fUp   := fWristZ - SHOULDER_Z;
fDist := SQRT(fOut * fOut + fUp * fUp);

bReachable := fDist < UPPER_ARM + FOREARM AND fDist > ABS(UPPER_ARM - FOREARM) + 1.0;
IF NOT bReachable THEN
    RETURN;
END_IF

// The law of cosines gives its corners. The elbow could be above or below
// that line; above keeps it clear of the belt.
q2 := F_Atan2(fOut, fUp)
      - ACOS((UPPER_ARM * UPPER_ARM + fDist * fDist - FOREARM * FOREARM) / (2.0 * UPPER_ARM * fDist));
q3 := 90.0 / DEG
      - ACOS((UPPER_ARM * UPPER_ARM + FOREARM * FOREARM - fDist * fDist) / (2.0 * UPPER_ARM * FOREARM));

// 3. Look at the gripper's axis from the forearm: joint 5 is the angle between
//    the two, joint 4 the side it bends to.
q23 := q2 + q3;
fSin1  := SIN(q1);    fCos1  := COS(q1);
fSin23 := SIN(q23);   fCos23 := COS(q23);
fAlong := (fCos1 * fAxisX + fSin1 * fAxisY) * fCos23 - fAxisZ * fSin23;
fSide  := -fSin1 * fAxisX + fCos1 * fAxisY;
fDown  := -(fCos1 * fAxisX + fSin1 * fAxisY) * fSin23 - fAxisZ * fCos23;

aJoint[1] := q1 * DEG;
aJoint[2] := q2 * DEG;
aJoint[3] := q3 * DEG;
aJoint[5] := F_Atan2(SQRT(fSide * fSide + fDown * fDown), fAlong) * DEG;
IF aJoint[5] > 0.01 THEN              // in line with the forearm, joint 4 can stay where it is
    aJoint[4] := F_Atan2(fSide, fDown) * DEG;
END_IF

// 4. Joint 6 turns the gripper about its own axis. fN and fT are the forearm's
//    direction, measured across the gripper.
fN := (-fSinA * fCosC + fCosA * fSinB * fSinC) * fCos1 * fCos23
      + (fCosA * fCosC + fSinA * fSinB * fSinC) * fSin1 * fCos23
      - fCosB * fSinC * fSin23;
fT := (fSinA * fSinC + fCosA * fSinB * fCosC) * fCos1 * fCos23
      + (-fCosA * fSinC + fSinA * fSinB * fCosC) * fSin1 * fCos23
      - fCosB * fCosC * fSin23;
IF aJoint[5] > 0.01 THEN
    q6 := F_Atan2(fN, fT) * DEG;
    // of all the angles that look the same, take the one nearest to where it is
    WHILE q6 - aJoint[6] > 180.0 DO
        q6 := q6 - 360.0;
    END_WHILE
    WHILE q6 - aJoint[6] < -180.0 DO
        q6 := q6 + 360.0;
    END_WHILE
    aJoint[6] := q6;
END_IF
END_FUNCTION_BLOCK

// The angle of the point (fX, fY), all the way round: -pi to pi.
FUNCTION F_Atan2 : LREAL
VAR_INPUT
    fY : LREAL;
    fX : LREAL;
END_VAR
IF fX > 0.0 THEN
    F_Atan2 := ATAN(fY / fX);
ELSIF fX < 0.0 THEN
    F_Atan2 := ATAN(fY / fX) + SEL(fY < 0.0, 3.141592653589793, -3.141592653589793);
ELSE
    F_Atan2 := SEL(fY < 0.0, SEL(fY > 0.0, 0.0, 1.5707963267948966), -1.5707963267948966);
END_IF
END_FUNCTION
`

export const ROBOT_MOVE = `// One move of the gripper: straight up, round the robot at a safe height, and
// straight down, with round corners. A straight line across would pass close to
// the robot's foot, where joint 1 cannot turn fast enough to follow.
// Either end may itself be moving, like a box on the belt.
FUNCTION_BLOCK FB_ArchMove
VAR_INPUT
    stFrom    : ST_Pose;
    stTo      : ST_Pose;
    fTravelZ  : LREAL := 1250.0;    // height of the flat part, mm
    fRadius   : LREAL := 260.0;     // of the round corners, mm
    fSpeed    : LREAL := 4800.0;    // highest speed, mm/s
    fAccel    : LREAL := 14000.0;    // highest acceleration, mm/s2
    fDt       : LREAL;              // seconds that pass now; less than a cycle = slower
END_VAR
VAR_OUTPUT
    stPose    : ST_Pose;            // where the gripper should be now
    bDone     : BOOL;
    fProgress : LREAL;              // 0 .. 1
END_VAR
VAR
    fTime, fDuration : LREAL;
    fReach1, fReach2 : LREAL;       // distance from the robot at either end ...
    fAngle1, fAngle2 : LREAL;       // ... and the direction, radians
    fAcross   : LREAL;              // distance over the floor
    r1, r2    : LREAL;              // the two corners
    fUp, fArc1, fFlat, fArc2, fDown : LREAL;    // the five pieces of the path
    fLength   : LREAL;
    s, d      : LREAL;              // way along the path, way over the floor
    fReach, fAngle : LREAL;
END_VAR
VAR CONSTANT
    PI        : LREAL := 3.141592653589793;
END_VAR

// 1. The shape of the path.
fReach1 := SQRT(stFrom.fX * stFrom.fX + stFrom.fY * stFrom.fY);
fReach2 := SQRT(stTo.fX * stTo.fX + stTo.fY * stTo.fY);
fAngle1 := F_Atan2(stFrom.fY, stFrom.fX);
fAngle2 := F_Atan2(stTo.fY, stTo.fX);
fAcross := SQRT(EXPT(fReach2 - fReach1, 2) + EXPT(MAX(fReach1, fReach2) * (fAngle2 - fAngle1), 2));
r1      := MAX(MIN(fRadius, fTravelZ - stFrom.fZ, fAcross / 2.0), 0.0);
r2      := MAX(MIN(fRadius, fTravelZ - stTo.fZ, fAcross / 2.0), 0.0);
fUp     := fTravelZ - stFrom.fZ - r1;
fArc1   := r1 * PI / 2.0;
fFlat   := fAcross - r1 - r2;
fArc2   := r2 * PI / 2.0;
fDown   := fTravelZ - stTo.fZ - r2;
fLength := fUp + fArc1 + fFlat + fArc2 + fDown;

// 2. The time it takes, so that neither limit is broken.
IF fDuration = 0.0 THEN
    fDuration := MAX(2.0 * fLength / fSpeed, SQRT(2.0 * PI * fLength / fAccel), 0.05);
END_IF
fTime     := MIN(fTime + fDt, fDuration);
fProgress := fTime / fDuration;
bDone     := fTime >= fDuration;

// 3. How far along we are. This curve starts and ends without speed and without
//    acceleration, so nothing jerks.
s := fLength * (fProgress - SIN(2.0 * PI * fProgress) / (2.0 * PI));

// 4. The point there.
IF s < fUp THEN
    d := 0.0;
    stPose.fZ := stFrom.fZ + s;
ELSIF s < fUp + fArc1 THEN
    s := (s - fUp) / r1;                                  // now an angle
    d := r1 * (1.0 - COS(s));
    stPose.fZ := fTravelZ - r1 + r1 * SIN(s);
ELSIF s < fUp + fArc1 + fFlat THEN
    d := r1 + s - fUp - fArc1;
    stPose.fZ := fTravelZ;
ELSIF s < fUp + fArc1 + fFlat + fArc2 THEN
    s := (s - fUp - fArc1 - fFlat) / r2;
    d := fAcross - r2 + r2 * SIN(s);
    stPose.fZ := fTravelZ - r2 + r2 * COS(s);
ELSE
    d := fAcross;
    stPose.fZ := stTo.fZ + fLength - s;
END_IF
IF fAcross > 0.001 THEN
    d := d / fAcross;
ELSE
    d := fProgress;
END_IF
fReach := fReach1 + (fReach2 - fReach1) * d;
fAngle := fAngle1 + (fAngle2 - fAngle1) * d;
stPose.fX   := fReach * COS(fAngle);
stPose.fY   := fReach * SIN(fAngle);
stPose.fYaw := stFrom.fYaw + (stTo.fYaw - stFrom.fYaw) * d;

// Call this once before a new move.
METHOD Start
fTime := 0.0;
fDuration := 0.0;
bDone := FALSE;
END_METHOD
END_FUNCTION_BLOCK
`

export const ROBOT_PALLET = `// Where box number nBox (0, 1, 2 ...) belongs on the pallet: the pose of the
// gripper when it lets go. Nine boxes make a layer. Every second layer is
// turned round, so the boxes hold each other like bricks.
FUNCTION F_PalletPose : ST_Pose
VAR_INPUT
    nBox : INT;
END_VAR
VAR CONSTANT
    PALLET_X   : LREAL := 1250.0;    // middle of the pallet
    PALLET_TOP : LREAL := 400.0;     // height of its deck
    BOX_H      : LREAL := 220.0;
    PITCH      : LREAL := 267.0;     // a box is 400 x 266 mm, plus a hair of air
END_VAR
VAR
    nLayer, nPlace : INT;
END_VAR

nLayer := nBox / 9;
nPlace := nBox MOD 9;

IF nPlace < 6 THEN                   // three rows of two, lying along X
    F_PalletPose.fX   := PALLET_X + 200.5 - (nPlace MOD 2) * 401.0;
    F_PalletPose.fY   := 466.0 - (nPlace / 2) * PITCH;
    F_PalletPose.fYaw := 0.0;
ELSE                                 // one row of three, standing along Y
    F_PalletPose.fX   := PALLET_X + PITCH - (nPlace - 6) * PITCH;
    F_PalletPose.fY   := -400.0;
    F_PalletPose.fYaw := 90.0;
END_IF
IF nLayer MOD 2 = 1 THEN
    F_PalletPose.fY := -F_PalletPose.fY;
END_IF
F_PalletPose.fZ     := PALLET_TOP + (nLayer + 1) * BOX_H;
F_PalletPose.fPitch := 90.0;
F_PalletPose.fRoll  := 0.0;
END_FUNCTION
`

export const ROBOT_MAIN = `// A robot picks boxes off a moving belt and stacks them on a pallet.
// This program is all the control there is: it plans the path and works out
// the six joint angles in every cycle.
PROGRAM MAIN
VAR CONSTANT
    BOXES      : INT   := 18;         // on a full pallet: two layers of nine
    CAMERA_X   : LREAL := -1000.0;    // where the camera looks at the belt, mm
    BELT_Y     : LREAL := -1050.0;    // middle of the belt
    BOX_TOP    : LREAL := 920.0;      // top of a box on the belt
    PICK_FROM  : LREAL := -760.0;     // a box can be fetched from here on ...
    PICK_TO    : LREAL := 330.0;      // ... and the belt waits when one gets this far
    COUNTS     : LREAL := 10.0;       // encoder counts per mm
    QUEUE_MAX  : INT   := 7;
END_VAR
VAR
    eStep      : E_Step;
    bRunning   : BOOL;
    fOverride  : LREAL;               // 0 = stands still, 1 = full speed
    fDt        : LREAL;               // seconds per cycle

    fbCamera   : R_TRIG;
    aQueue     : ARRAY[0..QUEUE_MAX] OF ST_Box;    // boxes on their way
    nIn, nOut  : INT;
    stBox      : ST_Box;              // the one the robot is after
    stBoxNow   : ST_Pose;             // where that one is at this moment
    fNextX     : LREAL;               // where the first box in the queue is

    stWait     : ST_Pose := (fX := -200.0, fY := -820.0, fZ := 1250.0);
    stStart    : ST_Pose;             // where the current move began
    stPose     : ST_Pose := (fX := -200.0, fY := -820.0, fZ := 1250.0);
    fbMove     : FB_ArchMove;
    fbArm      : FB_RobotKinematics;
    bClear     : BOOL := TRUE;        // the gripper is away from the pallet
    fbDwell    : TON;                 // time for the vacuum
    fbPallet   : R_TRIG;
    nPlaced    : INT;                 // boxes on this pallet
    nTotal     : UDINT;
    nMissed    : UDINT;
END_VAR

fDt := UDINT_TO_LREAL(_TaskInfo[1].CycleTime) * 1.0E-7;

// 1. Start, stop and safety. After somebody has stepped through the light
//    curtain, only the start button brings the robot back to life.
IF NOT bStop OR NOT bCurtainClear OR NOT bDrivesOk THEN
    bRunning := FALSE;
ELSIF bStart THEN
    bRunning := TRUE;
END_IF

// Stopping means slowing down along the path: time itself runs slower.
IF bRunning THEN
    fOverride := MIN(fOverride + fDt / 0.6, 1.0);
ELSE
    fOverride := MAX(fOverride - fDt / 0.25, 0.0);
END_IF

// 2. The camera sees every box once. Keep what it saw in a queue.
fbCamera(CLK := bCameraBox);
IF fbCamera.Q THEN
    aQueue[nIn].nEncoder := nEncoder;
    aQueue[nIn].fY       := fCameraY;
    aQueue[nIn].fAngle   := fCameraAngle;
    nIn := (nIn + 1) MOD (QUEUE_MAX + 1);
END_IF

// The encoder says how far a box has travelled since then.
fNextX := CAMERA_X + UDINT_TO_LREAL(nEncoder - aQueue[nOut].nEncoder) / COUNTS;
stBoxNow.fX   := CAMERA_X + UDINT_TO_LREAL(nEncoder - stBox.nEncoder) / COUNTS;
stBoxNow.fY   := BELT_Y + stBox.fY;
stBoxNow.fZ   := BOX_TOP;
stBoxNow.fYaw := stBox.fAngle;

// 3. The sequence.
CASE eStep OF
    E_Step.Waiting:
        stStart := stPose;
        IF nPlaced >= BOXES AND bClear THEN
            eStep := E_Step.ChangePallet;
        ELSIF nPlaced < BOXES AND nIn <> nOut AND fNextX > PICK_FROM AND bRunning THEN
            stBox   := aQueue[nOut];
            nOut    := (nOut + 1) MOD (QUEUE_MAX + 1);
            fbMove.Start();
            eStep   := E_Step.GoToBox;
        ELSIF NOT bClear THEN        // no box yet: wait above the belt
            fbMove.Start();
            eStep   := E_Step.GoToWait;
        END_IF

    E_Step.GoToBox:                  // the target moves with the belt
        fbMove(stFrom := stStart, stTo := stBoxNow, fDt := fDt * fOverride, stPose => stPose);
        IF fbMove.bDone THEN
            eStep := E_Step.Grip;
        END_IF

    E_Step.Grip:                     // ride along until the vacuum holds
        stPose := stBoxNow;
        bGripper := TRUE;
        IF bVacuumOk THEN
            fbMove.Start();
            eStep := E_Step.GoToPallet;
        ELSIF fbDwell.Q THEN         // nothing there: let it go
            bGripper := FALSE;
            nMissed  := nMissed + 1;
            bClear   := FALSE;
            eStep    := E_Step.Waiting;
        END_IF

    E_Step.GoToPallet:
        bClear := FALSE;
        fbMove(stFrom := stBoxNow, stTo := F_PalletPose(nPlaced), fDt := fDt * fOverride, stPose => stPose);
        IF fbMove.bDone THEN
            eStep := E_Step.Release;
        END_IF

    E_Step.Release:
        bGripper := FALSE;
        IF NOT bVacuumOk THEN
            nPlaced := nPlaced + 1;
            nTotal  := nTotal + 1;
            eStep   := E_Step.Waiting;
        END_IF

    E_Step.GoToWait:
        fbMove(stFrom := stStart, stTo := stWait, fDt := fDt * fOverride, stPose => stPose);
        IF fbMove.bDone THEN
            bClear := TRUE;
            eStep  := E_Step.Waiting;
        END_IF

    E_Step.ChangePallet:
        bPalletAway := TRUE;
        IF fbPallet.Q THEN           // an empty one has arrived
            bPalletAway := FALSE;
            nPlaced := 0;
            eStep := E_Step.Waiting;
        END_IF
END_CASE
fbDwell(IN := eStep = E_Step.Grip, PT := T#700MS);
fbPallet(CLK := bPalletReady);

// 4. From the pose to the joints.
fbArm(stPose := stPose);
fJoint1 := fbArm.aJoint[1];
fJoint2 := fbArm.aJoint[2];
fJoint3 := fbArm.aJoint[3];
fJoint4 := fbArm.aJoint[4];
fJoint5 := fbArm.aJoint[5];
fJoint6 := fbArm.aJoint[6];
bDrivesOn := bDrivesOk;

// 5. The belt runs, but never past the robot with a box it has not fetched yet.
bBelt := bRunning AND NOT (nIn <> nOut AND fNextX > PICK_TO);

bLampGreen  := bRunning;
bLampYellow := NOT bRunning AND bCurtainClear AND bDrivesOk;
bLampRed    := NOT bCurtainClear OR NOT bDrivesOk;

// Try it: set fbMove.fSpeed to 1000.0 in the watch list, or change the
// pattern in F_PalletPose while the robot works.
END_PROGRAM
`
