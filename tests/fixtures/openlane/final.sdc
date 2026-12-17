# OpenLane final signoff SDC (excerpt, realistic)
set_units -time ns
create_clock -name clk -period 25.0 [get_ports clk]
create_clock -name clk_dco -period 10.0 [get_ports {clk_dco}]
create_generated_clock -name clk_div -source [get_ports clk] -divide_by 2 [get_pins divider/Q]
set_clock_uncertainty 0.25 [get_clocks clk]
set_clock_transition 0.15 [get_clocks clk]
set_input_delay 2.0 -clock clk [get_ports wb_rst_i]
set_output_delay 1.5 -clock clk [get_ports wb_ack_o]
set_max_fanout 16 [current_design]
