def path obj_c_star {
    d = "M50 4 L63.5 34.4 L96.6 38 L71.8 60.4 L78.8 93 L50 76.5 L21.2 93 L28.2 60.4 L3.4 38 L36.5 34.4 Z"
    x = 30%
    y = 25%
    viewBox = "0 0 100 100"
    borderWidth = 2
    borderColor = 0xffffff
    fillColor = 0xffd700
    width = 20%
    duration = 3s
}

def path obj_c_circle {
    d = "M50 0 A50 50 0 1 0 50 100 A50 50 0 1 0 50 0 Z"
    x = 55%
    y = 25%
    viewBox = "0 0 100 100"
    fillColor = 0x00a1d6
    fillAlpha = 0.8
    width = 15%
    duration = 3s
    alpha = 0
}
set obj_c_circle {} 0.5s
then set obj_c_circle { alpha = 1 } 0s
