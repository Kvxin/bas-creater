def text obj_c_ease {
    content = "缓动测试"
    x = 10%
    y = 20%
    duration = 3s
}
set obj_c_ease { x = 50% } 1s, "ease-out"
then set obj_c_ease { x = 85% y = 60% } 1.5s, "cubic-bezier(0.22, 1, 0.36, 1)"
