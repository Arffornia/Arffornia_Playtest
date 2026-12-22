scoreboard players enable @a kit
execute as @a[scores={kit=1}] run function demo:kit1
execute as @a[scores={kit=2}] run function demo:kit2
execute as @a[scores={kit=3}] run function demo:kit3
execute as @a[scores={kit=1..}] run scoreboard players set @s kit 0
