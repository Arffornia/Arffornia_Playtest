give @s minecraft:iron_block 24
give @s minecraft:copper_block 16
give @s minecraft:stone_bricks 128
give @s minecraft:smooth_stone 64
give @s minecraft:glass 32
give @s minecraft:redstone_block 1
give @s arffornia:seed_core 30
give @s arffornia:drive_core 4
give @s arffornia:osmium_lattice 4
give @s arffornia:charged_lens 2
tag @s add demo_goals
schedule function demo:goal_0 1s
tellraw @s {"text":"Kit 3 : le Noyau. Les objectifs du palier sont validés pour toi.","color":"gold"}
