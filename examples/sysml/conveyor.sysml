// A conveyor that carries boxes to a gate, controlled from a panel.
//   firstscan sysml examples/sysml/conveyor.sysml --check
package ConveyorLine {
    private import ScalarValues::*;
    private import SI::*;

    enum def Lamp {
        enum off;
        enum green;     // carrying boxes
        enum red;       // a box is stuck
    }

    item def StartPressed;
    item def ResetPressed;

    port def PanelPort {
        in item start : StartPressed;
        in item reset : ResetPressed;
        in attribute emergencyStopOk : Boolean;     // FALSE when the button is pressed or its wire is broken
        out attribute lamp : Lamp := Lamp::off;
    }

    part def Belt {
        doc /* Carries boxes to the gate at its end. */
        port panel : PanelPort;
        in attribute beam : Boolean;            // TRUE while a box is in front of the gate
        in attribute gateOpen : Boolean;
        out attribute boxHere : Boolean = beam;
        out attribute motor : Boolean := false;
        out attribute fast : Boolean := false;

        attribute mayRun : Boolean = panel.emergencyStopOk and not (beam and not gateOpen);

        state drive {
            entry; then idle;

            state idle {
                entry assign panel.lamp := Lamp::off;
            }
            accept StartPressed via panel if mayRun then moving;

            state moving {
                entry action startMotor { assign motor := true; assign panel.lamp := Lamp::green; }
                exit action stopMotor { assign motor := false; }

                first start then slow;
                state slow;
                // the way out of the state around it is taken one scan after this one, so look first
                accept after 2 [s] if mayRun then quick;
                state quick {
                    entry assign fast := true;
                    exit assign fast := false;
                }
            }
            transition emergencyStop
                first moving accept when not panel.emergencyStopOk then idle;
            transition gateIsShut
                first moving accept when beam and not gateOpen then waiting;

            state waiting;
            accept when not panel.emergencyStopOk then idle;
            accept when gateOpen then moving;
            accept after 5 [s] then jammed;

            state jammed {
                entry assign panel.lamp := Lamp::red;
            }
            accept ResetPressed via panel then idle;
        }
    }

    part def Gate {
        doc /* Opens for a box, and shuts behind it. */
        in attribute request : Boolean;
        out attribute isOpen : Boolean := false;

        state gate {
            entry; then shut;
            state shut;
            accept when request then opening;
            state opening;
            accept when not request then shut;
            accept after 1 [s] then open;
            state open {
                entry assign isOpen := true;
                exit assign isOpen := false;
            }
            accept when not request then shut;
        }
    }

    part line {
        part belt : Belt;
        part gate : Gate;
        bind gate.request = belt.boxHere;
        bind belt.gateOpen = gate.isOpen;

        assert constraint gateNotRammed {
            doc /* The belt shall not push a box against a gate that is shut. */
            not (belt.motor and belt.beam and not gate.isOpen)
        }
    }

    requirement def SafeBelt {
        doc /* With the emergency stop pressed, the belt shall stand still. */
        subject belt : Belt;
        assume constraint { not belt.panel.emergencyStopOk }
        require constraint { not belt.motor }
    }
    requirement emergencyStop : SafeBelt;
    requirement redLampMeansStopped {
        doc /* A red lamp shall mean that it is safe to clear the box. */
        subject belt : Belt;
        require constraint { belt.panel.lamp == Lamp::red implies not belt.motor and not belt.fast }
    }

    satisfy emergencyStop by line.belt;
    satisfy redLampMeansStopped by line.belt;
}
