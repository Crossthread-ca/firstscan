// The pump of pump.sysml with a mistake in it: the start does not look at the level. The pump then runs
// dry for one scan before the interlock stops it, which is easy to miss when trying it by hand.
//   firstscan sysml examples/sysml/pump-broken.sysml --check
package PumpStation {
    private import ScalarValues::*;
    private import SI::*;

    part def Pump {
        doc /* Pumps water out of a well, and never runs it dry. */

        in attribute start : Boolean;       // start button
        in attribute stop : Boolean;        // stop button
        in attribute reset : Boolean;       // clears a fault
        in attribute hasFlow : Boolean;      // flow switch in the outlet
        in attribute level : Real;          // level in the well, in percent

        out attribute run : Boolean := false;       // motor contactor
        out attribute alarm : Boolean := false;     // lamp on the panel

        attribute minLevel : Real = 10.0;       // below this the pump would run dry
        attribute restartLevel : Real = 20.0;   // enough water to start again

        attribute dry : Boolean = level < minLevel;

        state control {
            entry; then stopped;

            state stopped;
            accept when start and not stop
                then running;

            state running {
                entry action { assign run := true; }
                exit action { assign run := false; }
            }
            accept when dry then stopped;
            accept when stop then stopped;
            // running without flow: the valve is shut, or the pump has lost its water
            accept after 3 [s] if not hasFlow then fault;

            state fault {
                entry action { assign alarm := true; }
                exit action { assign alarm := false; }
            }
            accept when reset then stopped;
        }
    }

    requirement noDryRun {
        doc /* The pump shall not run when the well is almost empty. */
        subject pump : Pump;
        require constraint { not (pump.run and pump.level < pump.minLevel) }
    }

    requirement stopWins {
        doc /* The stop button shall stop the pump, also when start is held. */
        subject pump : Pump;
        assume constraint { pump.stop }
        require constraint { not pump.run }
    }

    requirement alarmMeansStopped {
        doc /* With the alarm on, the pump shall stand still. */
        subject pump : Pump;
        require constraint { pump.alarm implies not pump.run }
    }

    part pump : Pump;

    satisfy noDryRun by pump;
    satisfy stopWins by pump;
    satisfy alarmMeansStopped by pump;
}
