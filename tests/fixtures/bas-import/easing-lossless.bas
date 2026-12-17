def text eased {
    content = "原生缓动"
    x = 10%
    y = 20%
    duration = 3s
}
set eased { x = 50% } 1s, "ease-in"
then set eased { x = 90% y = 60% } 1.5s, "cubic-bezier(0.22, 1, 0.36, 1)"
